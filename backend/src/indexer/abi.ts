import { parseAbi } from 'viem';

export const vaultAbi = parseAbi([
  'event Deposited(address indexed owner, uint256 amount)',
  'event Withdrawn(address indexed owner, address indexed recipient, uint256 amount, uint256 nonce)',
  'struct Withdraw { address owner; address recipient; uint256 amount; uint256 nonce; uint256 deadline; }',
  'function deposit() payable',
  'function withdraw(Withdraw auth, bytes signature)',
  'function digest(Withdraw auth) view returns (bytes32)',
  'function balances(address owner) view returns (uint256)',
  'function nonces(address owner) view returns (uint256)',
  'function totalLiability() view returns (uint256)',
  'error InvalidSignature()',
  'error InvalidNonce(uint256 expected, uint256 provided)',
  'error InsufficientBalance(uint256 balance, uint256 amount)',
  'error Expired(uint256 deadline, uint256 timestamp)',
  'error ZeroAmount()',
  'error ZeroAddress()',
  'error TransferFailed()',
]);

export const vaultEvents = vaultAbi.filter((x) => x.type === 'event');
