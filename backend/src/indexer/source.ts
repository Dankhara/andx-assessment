import { createPublicClient, http, type PublicClient } from 'viem';
import { vaultEvents } from './abi.js';
import type { ChainEvent, Header } from './types.js';

/** Minimal chain-read interface the indexer depends on; tests wrap it to inject faults. */
export interface ChainSource {
  getBlockNumber(): Promise<number>;
  /** Throws BlockNotFoundError if the height does not exist on the current chain. */
  getHeader(n: number): Promise<Header>;
  /** Raw events for [from, to], as returned by the node (unverified). */
  getEvents(from: number, to: number): Promise<ChainEvent[]>;
}

export class BlockNotFoundError extends Error {}

export class ViemChainSource implements ChainSource {
  readonly client: PublicClient;
  constructor(
    rpcUrl: string,
    private readonly contract: `0x${string}`,
    timeoutMs: number,
  ) {
    // retryCount 0: retries are owned by the indexer's scheduler, not hidden inside the transport.
    this.client = createPublicClient({ transport: http(rpcUrl, { timeout: timeoutMs, retryCount: 0 }) });
  }

  async getBlockNumber(): Promise<number> {
    return Number(await this.client.getBlockNumber({ cacheTime: 0 }));
  }

  async getHeader(n: number): Promise<Header> {
    let b;
    try {
      b = await this.client.getBlock({ blockNumber: BigInt(n), includeTransactions: false });
    } catch (e) {
      if ((e as Error).name === 'BlockNotFoundError') throw new BlockNotFoundError(`block ${n} not found`);
      throw e;
    }
    if (!b || b.hash === null || b.number === null) throw new BlockNotFoundError(`block ${n} not found`);
    return { number: Number(b.number), hash: b.hash.toLowerCase(), parentHash: b.parentHash.toLowerCase(), timestamp: Number(b.timestamp) };
  }

  async getEvents(from: number, to: number): Promise<ChainEvent[]> {
    const logs = await this.client.getLogs({ address: this.contract, events: vaultEvents, fromBlock: BigInt(from), toBlock: BigInt(to), strict: true });
    return logs.map((l) => {
      if (l.removed) throw new Error('node returned removed log');
      if (l.blockHash === null || l.transactionHash === null || l.logIndex === null || l.blockNumber === null || l.transactionIndex === null) {
        throw new Error('node returned pending log');
      }
      if (l.address.toLowerCase() !== this.contract.toLowerCase()) throw new Error('log from unexpected address');
      const base = {
        blockNumber: Number(l.blockNumber),
        blockHash: l.blockHash.toLowerCase(),
        txHash: l.transactionHash.toLowerCase(),
        txIndex: l.transactionIndex,
        logIndex: l.logIndex,
      };
      if (l.eventName === 'Deposited') {
        return { ...base, kind: 'deposit', owner: l.args.owner.toLowerCase(), recipient: null, amountWei: l.args.amount.toString(), nonce: null };
      }
      return {
        ...base,
        kind: 'withdrawal',
        owner: l.args.owner.toLowerCase(),
        recipient: l.args.recipient.toLowerCase(),
        amountWei: l.args.amount.toString(),
        nonce: l.args.nonce.toString(),
      };
    });
  }
}
