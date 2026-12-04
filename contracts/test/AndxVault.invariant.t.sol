// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console2} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {AndxVault} from "../src/AndxVault.sol";
import {IAndxVault} from "../src/IAndxVault.sol";

/// Recipient that attempts to replay the auth it is paid with, from inside its receive().
contract CallbackReceiver {
    AndxVault immutable vault;
    IAndxVault.Withdraw internal pendingAuth;
    bytes internal pendingSig;
    bool internal armed;
    uint256 public reentrySucceeded;

    constructor(AndxVault v) {
        vault = v;
    }

    function arm(IAndxVault.Withdraw memory a, bytes memory s) external {
        pendingAuth = a;
        pendingSig = s;
        armed = true;
    }

    receive() external payable {
        if (!armed) return;
        armed = false;
        try vault.withdraw(pendingAuth, pendingSig) {
            reentrySucceeded++;
        } catch {}
    }
}

contract VaultHandler is Test {
    AndxVault public immutable vault;
    CallbackReceiver public immutable callback;
    uint256[3] internal pks = [uint256(0xA11CE), uint256(0xB0B), uint256(0xCA401)];
    address[3] public owners;
    address[3] internal plainRecipients;

    // Independent ghost model
    mapping(address => uint256) public modelBalance;
    mapping(address => uint256) public modelNonce;
    uint256 public modelLiability;
    mapping(bytes32 => uint256) public successPerOwnerNonce;
    uint256 public maxSuccessPerOwnerNonce;
    uint256 public paidOut;
    uint256 public forced;

    // Counters so an all-revert run cannot look strong.
    uint256 public depositsOk;
    uint256 public withdrawalsOk;
    uint256 public withdrawalsToCallbackOk;
    uint256 public invalidAttempts;
    uint256 public invalidAccepted;
    uint256 public timeWarps;

    constructor(AndxVault v) {
        vault = v;
        callback = new CallbackReceiver(v);
        for (uint256 i; i < 3; ++i) {
            owners[i] = vm.addr(pks[i]);
            plainRecipients[i] = address(uint160(0x1000 + i));
        }
    }

    function _sign(uint256 pk, IAndxVault.Withdraw memory a) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, vault.digest(a));
        return abi.encodePacked(r, s, v);
    }

    function deposit(uint256 ownerSeed, uint256 amount) external {
        uint256 i = ownerSeed % 3;
        amount = bound(amount, 1, 1_000 ether);
        vm.deal(owners[i], amount);
        vm.prank(owners[i]);
        vault.deposit{value: amount}();
        modelBalance[owners[i]] += amount;
        modelLiability += amount;
        depositsOk++;
    }

    function withdrawValid(uint256 ownerSeed, uint256 amount, uint256 recipientSeed, uint256 deadlineOffset) external {
        uint256 i = ownerSeed % 3;
        address owner = owners[i];
        uint256 bal = modelBalance[owner];
        if (bal == 0) return;
        amount = bound(amount, 1, bal);
        bool toCallback = recipientSeed % 4 == 0;
        address recipient = toCallback ? address(callback) : plainRecipients[recipientSeed % 3];
        uint256 nonce = modelNonce[owner];
        IAndxVault.Withdraw memory a =
            IAndxVault.Withdraw(owner, recipient, amount, nonce, block.timestamp + bound(deadlineOffset, 0, 1 days));
        bytes memory sig = _sign(pks[i], a);
        if (toCallback) callback.arm(a, sig); // replay attempt from inside receive()

        vault.withdraw(a, sig);
        modelBalance[owner] -= amount;
        modelLiability -= amount;
        modelNonce[owner] = nonce + 1;
        paidOut += amount;
        _countSuccess(owner, nonce);
        withdrawalsOk++;
        if (toCallback) withdrawalsToCallbackOk++;
    }

    /// Invalid variants: replay of a used nonce, expired deadline, wrong signer, overdraft, tampered field.
    function withdrawInvalid(uint256 ownerSeed, uint256 kind, uint256 amount) external {
        uint256 i = ownerSeed % 3;
        address owner = owners[i];
        uint256 bal = modelBalance[owner];
        uint256 nonce = modelNonce[owner];
        kind = kind % 5;
        amount = bound(amount, 1, 1_000 ether);
        IAndxVault.Withdraw memory a = IAndxVault.Withdraw(owner, plainRecipients[0], amount, nonce, block.timestamp);
        bytes memory sig;
        if (kind == 0) {
            if (nonce == 0) return; // nothing to replay yet
            a.nonce = nonce - 1;
            a.amount = bal == 0 ? 1 : 1 + (amount % bal);
            sig = _sign(pks[i], a);
        } else if (kind == 1) {
            a.deadline = block.timestamp - 1;
            a.amount = bal == 0 ? 1 : 1 + (amount % bal);
            sig = _sign(pks[i], a);
        } else if (kind == 2) {
            a.amount = bal == 0 ? 1 : 1 + (amount % bal);
            sig = _sign(pks[(i + 1) % 3], a); // other owner's key
        } else if (kind == 3) {
            a.amount = bal + amount; // overdraft
            sig = _sign(pks[i], a);
        } else {
            a.amount = bal == 0 ? 1 : 1 + (amount % bal);
            sig = _sign(pks[i], a);
            a.recipient = plainRecipients[1]; // tampered after signing
        }
        invalidAttempts++;
        try vault.withdraw(a, sig) {
            invalidAccepted++;
        } catch {}
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 2 days));
        timeWarps++;
    }

    function forceEth(uint256 amount) external {
        amount = bound(amount, 1, 10 ether);
        vm.deal(address(vault), address(vault).balance + amount); // models selfdestruct/coinbase
        forced += amount;
    }

    function _countSuccess(address owner, uint256 nonce) internal {
        bytes32 k = keccak256(abi.encode(owner, nonce));
        uint256 c = ++successPerOwnerNonce[k];
        if (c > maxSuccessPerOwnerNonce) maxSuccessPerOwnerNonce = c;
    }

    function ownerAt(uint256 i) external view returns (address) {
        return owners[i];
    }
}

contract AndxVaultInvariantTest is StdInvariant, Test {
    AndxVault vault;
    VaultHandler handler;

    function setUp() public {
        vm.warp(1_700_000_000);
        vault = new AndxVault();
        handler = new VaultHandler(vault);
        targetContract(address(handler));
        bytes4[] memory sel = new bytes4[](5);
        sel[0] = VaultHandler.deposit.selector;
        sel[1] = VaultHandler.withdrawValid.selector;
        sel[2] = VaultHandler.withdrawInvalid.selector;
        sel[3] = VaultHandler.warp.selector;
        sel[4] = VaultHandler.forceEth.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: sel}));
    }

    function invariant_modelMatchesBalancesAndNonces() public view {
        uint256 sum;
        for (uint256 i; i < 3; ++i) {
            address o = handler.ownerAt(i);
            assertEq(vault.balances(o), handler.modelBalance(o), "balance");
            assertEq(vault.nonces(o), handler.modelNonce(o), "nonce");
            sum += vault.balances(o);
        }
        assertEq(vault.totalLiability(), handler.modelLiability(), "liability model");
        assertEq(vault.totalLiability(), sum, "liability == sum(balances)");
    }

    function invariant_backingCoversLiability() public view {
        assertGe(address(vault).balance, vault.totalLiability());
        assertEq(address(vault).balance, vault.totalLiability() + handler.forced());
    }

    function invariant_atMostOncePerOwnerNonce() public view {
        assertLe(handler.maxSuccessPerOwnerNonce(), 1);
        assertEq(handler.invalidAccepted(), 0, "an invalid withdrawal succeeded");
        assertEq(handler.callback().reentrySucceeded(), 0, "reentrant replay succeeded");
    }

    /// Appends this run's successful-action counts (one CSV line per run) so the evidence shows the
    /// suite is not an all-revert run. Summarized by `make test-contracts`.
    function afterInvariant() external {
        vm.writeLine(
            "invariant-metrics/runs.csv",
            string.concat(
                vm.toString(handler.depositsOk()), ",", vm.toString(handler.withdrawalsOk()), ",",
                vm.toString(handler.withdrawalsToCallbackOk()), ",", vm.toString(handler.invalidAttempts()), ",",
                vm.toString(handler.invalidAccepted()), ",", vm.toString(handler.timeWarps())
            )
        );
        console2.log("deposits ok          ", handler.depositsOk());
        console2.log("withdrawals ok       ", handler.withdrawalsOk());
        console2.log("  ...to callback     ", handler.withdrawalsToCallbackOk());
        console2.log("invalid attempts     ", handler.invalidAttempts());
        console2.log("time warps           ", handler.timeWarps());
    }
}
