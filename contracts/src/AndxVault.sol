// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IAndxVault} from "./IAndxVault.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title AndxVault
/// @notice Native-ETH vault. Owners deposit; anyone may submit an owner-signed EIP-712
///         withdrawal. No admin, no sweep, no mint.
/// Invariants:
///   - totalLiability == sum(balances)
///   - address(this).balance >= totalLiability   (forced ETH can make it strictly greater)
///   - each (owner, nonce) authorizes at most one successful withdrawal
contract AndxVault is IAndxVault, EIP712, ReentrancyGuard {
    bytes32 public constant WITHDRAW_TYPEHASH =
        keccak256("Withdraw(address owner,address recipient,uint256 amount,uint256 nonce,uint256 deadline)");

    mapping(address => uint256) public override balances;
    mapping(address => uint256) public override nonces;
    uint256 public override totalLiability;

    error ZeroAmount();
    error ZeroAddress();
    error InsufficientBalance(uint256 balance, uint256 amount);
    error InvalidNonce(uint256 expected, uint256 provided);
    error Expired(uint256 deadline, uint256 timestamp);
    error InvalidSignature();
    error TransferFailed();
    error DirectTransferNotAllowed();

    constructor() EIP712("AndX Vault", "1") {}

    function deposit() external payable override nonReentrant {
        if (msg.value == 0) revert ZeroAmount();
        balances[msg.sender] += msg.value;
        totalLiability += msg.value;
        emit Deposited(msg.sender, msg.value);
    }

    function withdraw(Withdraw calldata auth, bytes calldata signature) external override nonReentrant {
        if (auth.owner == address(0) || auth.recipient == address(0)) revert ZeroAddress();
        if (auth.amount == 0) revert ZeroAmount();
        if (block.timestamp > auth.deadline) revert Expired(auth.deadline, block.timestamp);
        uint256 expectedNonce = nonces[auth.owner];
        if (auth.nonce != expectedNonce) revert InvalidNonce(expectedNonce, auth.nonce);
        uint256 bal = balances[auth.owner];
        if (auth.amount > bal) revert InsufficientBalance(bal, auth.amount);

        // OZ ECDSA: exactly 65 bytes, rejects high-s, v not in {27,28}, and zero recovery.
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecoverCalldata(digest(auth), signature);
        if (err != ECDSA.RecoverError.NoError || signer != auth.owner) revert InvalidSignature();

        // Effects before interaction (CEI). The external call happens last; any revert
        // in the recipient reverts these writes too.
        unchecked {
            balances[auth.owner] = bal - auth.amount; // checked above
        }
        totalLiability -= auth.amount;
        nonces[auth.owner] = expectedNonce + 1;
        emit Withdrawn(auth.owner, auth.recipient, auth.amount, auth.nonce);

        (bool ok,) = auth.recipient.call{value: auth.amount}("");
        if (!ok) revert TransferFailed();
    }

    function digest(Withdraw calldata auth) public view override returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(WITHDRAW_TYPEHASH, auth.owner, auth.recipient, auth.amount, auth.nonce, auth.deadline))
        );
    }

    /// @notice Domain separator for off-chain tooling (bound to current chainId and this address).
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// Plain ETH transfers are rejected so they cannot create untracked credit by accident.
    /// (Forced ETH via selfdestruct/coinbase can still arrive; invariant is balance >= liability.)
    receive() external payable {
        revert DirectTransferNotAllowed();
    }
}
