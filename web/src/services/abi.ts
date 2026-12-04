import { parseAbi } from 'viem';
export const vaultAbi = parseAbi([
  'struct Withdraw { address owner; address recipient; uint256 amount; uint256 nonce; uint256 deadline; }',
  'function deposit() payable',
  'function withdraw(Withdraw auth, bytes signature)',
  'function balances(address owner) view returns (uint256)',
  'function nonces(address owner) view returns (uint256)',
  'error InvalidSignature()',
  'error InvalidNonce(uint256 expected, uint256 provided)',
  'error InsufficientBalance(uint256 balance, uint256 amount)',
  'error Expired(uint256 deadline, uint256 timestamp)',
  'error ZeroAmount()',
  'error ZeroAddress()',
  'error TransferFailed()',
]);
export const EXPECTED_CHAIN_ID = 31337;
/** Pre-signing fee estimate gas cap. Measured withdraw gasUsed on anvil: 77,345 (README). */
export const WITHDRAW_GAS_ESTIMATE = 95_000n;
