// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {AndxVault} from "../src/AndxVault.sol";
import {IAndxVault} from "../src/IAndxVault.sol";

/// Recipient that tries to re-enter the vault (withdraw replay and deposit) when paid.
contract ReentrantRecipient {
    AndxVault public immutable vault;
    IAndxVault.Withdraw public auth;
    bytes public sig;
    bool public armed;
    bool public reentryBlocked;
    uint256 public received;

    constructor(AndxVault v) {
        vault = v;
    }

    function arm(IAndxVault.Withdraw calldata a, bytes calldata s) external {
        auth = a;
        sig = s;
        armed = true;
    }

    receive() external payable {
        received += msg.value;
        if (armed) {
            armed = false;
            try vault.withdraw(auth, sig) {
                reentryBlocked = false;
            } catch {
                reentryBlocked = true;
            }
        }
    }
}

contract RevertingRecipient {
    receive() external payable {
        revert("no thanks");
    }
}

/// Used to force ETH into the vault without crediting anyone.
contract ForceSender {
    constructor(address payable target) payable {
        selfdestruct(target);
    }
}

contract AndxVaultTest is Test {
    AndxVault vault;
    uint256 alicePk = 0xA11CE;
    uint256 bobPk = 0xB0B;
    address alice;
    address bob;
    address carol = makeAddr("carol");
    address submitter = makeAddr("submitter");

    bytes32 constant TYPEHASH =
        keccak256("Withdraw(address owner,address recipient,uint256 amount,uint256 nonce,uint256 deadline)");
    uint256 constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    function setUp() public {
        vault = new AndxVault();
        alice = vm.addr(alicePk);
        bob = vm.addr(bobPk);
        vm.deal(alice, 100 ether);
        vm.deal(bob, 100 ether);
        vm.warp(1_000_000);
    }

    // ---------- helpers ----------
    function _auth(address owner, address to, uint256 amount, uint256 nonce, uint256 deadline)
        internal
        pure
        returns (IAndxVault.Withdraw memory)
    {
        return IAndxVault.Withdraw(owner, to, amount, nonce, deadline);
    }

    function _domain(string memory name, string memory version, uint256 chainId, address verifying)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes(name)),
                keccak256(bytes(version)),
                chainId,
                verifying
            )
        );
    }

    /// Independent digest computation (does not call vault.digest) so the test checks the contract.
    function _digestWith(bytes32 domainSep, IAndxVault.Withdraw memory a) internal pure returns (bytes32) {
        bytes32 structHash = keccak256(abi.encode(TYPEHASH, a.owner, a.recipient, a.amount, a.nonce, a.deadline));
        return keccak256(abi.encodePacked("\x19\x01", domainSep, structHash));
    }

    function _sign(uint256 pk, bytes32 d) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, d);
        return abi.encodePacked(r, s, v);
    }

    function _signAuth(uint256 pk, IAndxVault.Withdraw memory a) internal view returns (bytes memory) {
        return _sign(pk, _digestWith(_domain("AndX Vault", "1", block.chainid, address(vault)), a));
    }

    function _deposit(address who, uint256 amount) internal {
        vm.prank(who);
        vault.deposit{value: amount}();
    }

    // ---------- deposit ----------
    function test_deposit_creditsExactlyAndEmits() public {
        vm.expectEmit(true, false, false, true, address(vault));
        emit IAndxVault.Deposited(alice, 1 ether);
        _deposit(alice, 1 ether);
        assertEq(vault.balances(alice), 1 ether);
        assertEq(vault.totalLiability(), 1 ether);
        assertEq(vault.nonces(alice), 0);
    }

    function test_deposit_zeroReverts() public {
        vm.prank(alice);
        vm.expectRevert(AndxVault.ZeroAmount.selector);
        vault.deposit{value: 0}();
    }

    function test_plainTransferReverts_forcedEthKeepsBackingAboveLiability() public {
        vm.prank(alice);
        (bool ok,) = address(vault).call{value: 1 ether}("");
        assertFalse(ok);
        _deposit(alice, 1 ether);
        new ForceSender{value: 3 ether}(payable(address(vault)));
        assertEq(address(vault).balance, 4 ether);
        assertEq(vault.totalLiability(), 1 ether);
        assertGe(address(vault).balance, vault.totalLiability());
    }

    // ---------- digest ----------
    function test_digest_matchesIndependentEip712() public view {
        IAndxVault.Withdraw memory a = _auth(alice, carol, 5, 0, 2_000_000);
        assertEq(vault.digest(a), _digestWith(_domain("AndX Vault", "1", 31337, address(vault)), a));
        assertEq(vault.domainSeparator(), _domain("AndX Vault", "1", block.chainid, address(vault)));
    }

    // ---------- happy path ----------
    function test_withdraw_happyPath_bySomeoneElse() public {
        _deposit(alice, 3 ether);
        IAndxVault.Withdraw memory a = _auth(alice, carol, 1 ether, 0, block.timestamp + 1 hours);
        bytes memory sig = _signAuth(alicePk, a);
        vm.expectEmit(true, true, false, true, address(vault));
        emit IAndxVault.Withdrawn(alice, carol, 1 ether, 0);
        vm.prank(submitter);
        vault.withdraw(a, sig);
        assertEq(carol.balance, 1 ether);
        assertEq(vault.balances(alice), 2 ether);
        assertEq(vault.totalLiability(), 2 ether);
        assertEq(vault.nonces(alice), 1);
        assertEq(submitter.balance, 0, "no relayer fee");
    }

    // ---------- signature binding ----------
    function test_wrongSigner_reverts() public {
        _deposit(alice, 1 ether);
        IAndxVault.Withdraw memory a = _auth(alice, carol, 1, 0, block.timestamp);
        bytes memory sig = _signAuth(bobPk, a);
        vm.expectRevert(AndxVault.InvalidSignature.selector);
        vault.withdraw(a, sig);
    }

    function test_wrongDomainName_wrongVersion_wrongChain_wrongContract_revert() public {
        _deposit(alice, 1 ether);
        IAndxVault.Withdraw memory a = _auth(alice, carol, 1, 0, block.timestamp);
        bytes32[4] memory domains = [
            _domain("AndX Vault X", "1", block.chainid, address(vault)),
            _domain("AndX Vault", "2", block.chainid, address(vault)),
            _domain("AndX Vault", "1", 1, address(vault)),
            _domain("AndX Vault", "1", block.chainid, address(0xBEEF))
        ];
        for (uint256 i; i < 4; ++i) {
            bytes memory sig = _sign(alicePk, _digestWith(domains[i], a));
            vm.expectRevert(AndxVault.InvalidSignature.selector);
            vault.withdraw(a, sig);
        }
    }

    function test_signatureForOtherDeployment_notAccepted() public {
        AndxVault other = new AndxVault();
        _deposit(alice, 1 ether);
        IAndxVault.Withdraw memory a = _auth(alice, carol, 1, 0, block.timestamp);
        bytes memory sigOther = _sign(alicePk, other.digest(a));
        vm.expectRevert(AndxVault.InvalidSignature.selector);
        vault.withdraw(a, sigOther);
    }

    function test_chainIdChangeAfterSigning_rejects() public {
        _deposit(alice, 1 ether);
        IAndxVault.Withdraw memory a = _auth(alice, carol, 1, 0, block.timestamp + 10);
        bytes memory sig = _signAuth(alicePk, a);
        vm.chainId(999); // fork scenario: domain separator is recomputed for the new chain
        vm.expectRevert(AndxVault.InvalidSignature.selector);
        vault.withdraw(a, sig);
    }

    function test_changedRecipient_amount_deadline_rejected() public {
        _deposit(alice, 5 ether);
        IAndxVault.Withdraw memory a = _auth(alice, carol, 1 ether, 0, block.timestamp + 100);
        bytes memory sig = _signAuth(alicePk, a);

        IAndxVault.Withdraw memory b = a;
        b = _auth(alice, bob, 1 ether, 0, block.timestamp + 100);
        vm.expectRevert(AndxVault.InvalidSignature.selector);
        vault.withdraw(b, sig);

        b = _auth(alice, carol, 2 ether, 0, block.timestamp + 100);
        vm.expectRevert(AndxVault.InvalidSignature.selector);
        vault.withdraw(b, sig);

        b = _auth(alice, carol, 1 ether, 0, block.timestamp + 101);
        vm.expectRevert(AndxVault.InvalidSignature.selector);
        vault.withdraw(b, sig);

        // owner swap: bob's auth signed by alice
        _deposit(bob, 5 ether);
        b = _auth(bob, carol, 1 ether, 0, block.timestamp + 100);
        vm.expectRevert(AndxVault.InvalidSignature.selector);
        vault.withdraw(b, sig);

        assertEq(vault.nonces(alice), 0);
        assertEq(vault.balances(alice), 5 ether);
        vault.withdraw(a, sig); // original still valid
        assertEq(carol.balance, 1 ether);
    }

    // ---------- malformed signatures ----------
    function test_malformedSignatures_rejected() public {
        _deposit(alice, 1 ether);
        IAndxVault.Withdraw memory a = _auth(alice, carol, 1, 0, block.timestamp);
        bytes memory good = _signAuth(alicePk, a);

        bytes memory short64 = new bytes(64);
        for (uint256 i; i < 64; ++i) short64[i] = good[i];
        vm.expectRevert(AndxVault.InvalidSignature.selector);
        vault.withdraw(a, short64); // EIP-2098 compact form not accepted: exactly 65 bytes

        bytes memory long66 = abi.encodePacked(good, bytes1(0x00));
        vm.expectRevert(AndxVault.InvalidSignature.selector);
        vault.withdraw(a, long66);

        vm.expectRevert(AndxVault.InvalidSignature.selector);
        vault.withdraw(a, "");

        bytes memory badV = abi.encodePacked(good);
        badV[64] = bytes1(uint8(29));
        vm.expectRevert(AndxVault.InvalidSignature.selector);
        vault.withdraw(a, badV);

        // r = 0, s = 0 -> ecrecover returns address(0)
        bytes memory zeros = new bytes(65);
        zeros[64] = bytes1(uint8(27));
        vm.expectRevert(AndxVault.InvalidSignature.selector);
        vault.withdraw(a, zeros);
    }

    function test_highS_malleatedSignature_rejected() public {
        _deposit(alice, 1 ether);
        IAndxVault.Withdraw memory a = _auth(alice, carol, 1, 0, block.timestamp);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(alicePk, vault.digest(a));
        bytes32 highS = bytes32(SECP256K1_N - uint256(s));
        uint8 flippedV = v == 27 ? 28 : 27;
        // (r, n-s, v') recovers the same signer via raw ecrecover - prove it, then show the vault refuses it.
        assertEq(ecrecover(vault.digest(a), flippedV, r, highS), alice);
        vm.expectRevert(AndxVault.InvalidSignature.selector);
        vault.withdraw(a, abi.encodePacked(r, highS, flippedV));
        vault.withdraw(a, abi.encodePacked(r, s, v));
    }

    // ---------- replay / nonce ----------
    function test_replay_rejected() public {
        _deposit(alice, 3 ether);
        IAndxVault.Withdraw memory a = _auth(alice, carol, 1 ether, 0, block.timestamp + 1);
        bytes memory sig = _signAuth(alicePk, a);
        vault.withdraw(a, sig);
        vm.expectRevert(abi.encodeWithSelector(AndxVault.InvalidNonce.selector, 1, 0));
        vault.withdraw(a, sig);
        assertEq(carol.balance, 1 ether);
        assertEq(vault.balances(alice), 2 ether);
    }

    function test_futureNonce_rejected() public {
        _deposit(alice, 3 ether);
        IAndxVault.Withdraw memory a = _auth(alice, carol, 1, 1, block.timestamp);
        bytes memory sig = _signAuth(alicePk, a);
        vm.expectRevert(abi.encodeWithSelector(AndxVault.InvalidNonce.selector, 0, 1));
        vault.withdraw(a, sig);
    }

    /// Two different authorizations for the SAME nonce (e.g. two tabs): only the first mined succeeds.
    function test_concurrentNonceReuse_onlyOneSucceeds() public {
        _deposit(alice, 3 ether);
        IAndxVault.Withdraw memory a1 = _auth(alice, carol, 1 ether, 0, block.timestamp + 10);
        IAndxVault.Withdraw memory a2 = _auth(alice, bob, 2 ether, 0, block.timestamp + 10);
        bytes memory s1 = _signAuth(alicePk, a1);
        bytes memory s2 = _signAuth(alicePk, a2);
        vault.withdraw(a2, s2);
        vm.expectRevert(abi.encodeWithSelector(AndxVault.InvalidNonce.selector, 1, 0));
        vault.withdraw(a1, s1);
        assertEq(vault.balances(alice), 1 ether);
        assertEq(vault.nonces(alice), 1);
        assertEq(carol.balance, 0);
    }

    // ---------- deadline ----------
    function test_deadlineEqualToBlockTime_ok_oneSecondLate_rejected() public {
        _deposit(alice, 3 ether);
        IAndxVault.Withdraw memory a = _auth(alice, carol, 1, 0, block.timestamp);
        bytes memory sig = _signAuth(alicePk, a);
        vault.withdraw(a, sig); // deadline == block.timestamp accepted

        IAndxVault.Withdraw memory b = _auth(alice, carol, 1, 1, block.timestamp + 5);
        bytes memory sigB = _signAuth(alicePk, b);
        vm.warp(block.timestamp + 6);
        vm.expectRevert(abi.encodeWithSelector(AndxVault.Expired.selector, b.deadline, block.timestamp));
        vault.withdraw(b, sigB);
        assertEq(vault.nonces(alice), 1);
    }

    // ---------- amounts ----------
    function test_zeroAmount_and_overdraft_rejected() public {
        _deposit(alice, 1 ether);
        IAndxVault.Withdraw memory z = _auth(alice, carol, 0, 0, block.timestamp);
        bytes memory sz = _signAuth(alicePk, z);
        vm.expectRevert(AndxVault.ZeroAmount.selector);
        vault.withdraw(z, sz);

        IAndxVault.Withdraw memory o = _auth(alice, carol, 1 ether + 1, 0, block.timestamp);
        bytes memory so = _signAuth(alicePk, o);
        vm.expectRevert(abi.encodeWithSelector(AndxVault.InsufficientBalance.selector, 1 ether, 1 ether + 1));
        vault.withdraw(o, so);

        IAndxVault.Withdraw memory exact = _auth(alice, carol, 1 ether, 0, block.timestamp);
        vault.withdraw(exact, _signAuth(alicePk, exact));
        assertEq(vault.balances(alice), 0);
        assertEq(vault.totalLiability(), 0);
    }

    function test_zeroOwnerOrRecipient_rejected() public {
        IAndxVault.Withdraw memory a = _auth(address(0), carol, 1, 0, block.timestamp);
        vm.expectRevert(AndxVault.ZeroAddress.selector);
        vault.withdraw(a, new bytes(65));
        _deposit(alice, 1 ether);
        IAndxVault.Withdraw memory b = _auth(alice, address(0), 1, 0, block.timestamp);
        bytes memory sig = _signAuth(alicePk, b);
        vm.expectRevert(AndxVault.ZeroAddress.selector);
        vault.withdraw(b, sig);
    }

    function test_twoOwnersIsolated() public {
        _deposit(alice, 1 ether);
        _deposit(bob, 2 ether);
        // alice signs for more than her balance hoping to tap bob's credit
        IAndxVault.Withdraw memory a = _auth(alice, carol, 1.5 ether, 0, block.timestamp);
        bytes memory sig = _signAuth(alicePk, a);
        vm.expectRevert(abi.encodeWithSelector(AndxVault.InsufficientBalance.selector, 1 ether, 1.5 ether));
        vault.withdraw(a, sig);
        // bob's nonce unaffected by alice
        IAndxVault.Withdraw memory ok = _auth(alice, carol, 1 ether, 0, block.timestamp);
        vault.withdraw(ok, _signAuth(alicePk, ok));
        assertEq(vault.balances(bob), 2 ether);
        assertEq(vault.nonces(bob), 0);
        assertEq(vault.nonces(alice), 1);
    }

    /// 2^53 + 1 is not representable as an IEEE-754 double; it must survive exactly.
    function test_precisionAbove2pow53() public {
        uint256 amount = (uint256(1) << 53) + 1; // 9007199254740993 wei
        _deposit(alice, amount);
        assertEq(vault.balances(alice), 9007199254740993);
        IAndxVault.Withdraw memory a = _auth(alice, carol, amount - 2, 0, block.timestamp);
        vault.withdraw(a, _signAuth(alicePk, a));
        assertEq(carol.balance, 9007199254740991);
        assertEq(vault.balances(alice), 2);
        assertEq(vault.totalLiability(), 2);
    }

    function testFuzz_depositWithdraw_exactAccounting(uint96 dep, uint96 amt) public {
        vm.assume(dep > 0 && amt > 0 && amt <= dep);
        vm.deal(alice, uint256(dep));
        _deposit(alice, dep);
        IAndxVault.Withdraw memory a = _auth(alice, carol, amt, 0, block.timestamp);
        vault.withdraw(a, _signAuth(alicePk, a));
        assertEq(vault.balances(alice), uint256(dep) - amt);
        assertEq(vault.totalLiability(), uint256(dep) - amt);
        assertEq(carol.balance, amt);
        assertEq(address(vault).balance, vault.totalLiability());
    }

    // ---------- callbacks ----------
    function test_callbackRecipient_cannotReenter() public {
        ReentrantRecipient evil = new ReentrantRecipient(vault);
        _deposit(alice, 3 ether);
        IAndxVault.Withdraw memory a = _auth(alice, address(evil), 1 ether, 0, block.timestamp);
        bytes memory sig = _signAuth(alicePk, a);
        evil.arm(a, sig); // try to replay the same auth from inside receive()
        vault.withdraw(a, sig);
        assertTrue(evil.reentryBlocked());
        assertEq(evil.received(), 1 ether);
        assertEq(vault.balances(alice), 2 ether);
        assertEq(vault.nonces(alice), 1);
        assertEq(vault.totalLiability(), 2 ether);
    }

    function test_callbackRecipient_reenterWithNextNonce_blocked() public {
        ReentrantRecipient evil = new ReentrantRecipient(vault);
        _deposit(alice, 3 ether);
        IAndxVault.Withdraw memory a = _auth(alice, address(evil), 1 ether, 0, block.timestamp);
        IAndxVault.Withdraw memory next = _auth(alice, address(evil), 1 ether, 1, block.timestamp);
        evil.arm(next, _signAuth(alicePk, next)); // valid once nonce is 1, but nonReentrant must block nesting
        vault.withdraw(a, _signAuth(alicePk, a));
        assertTrue(evil.reentryBlocked());
        assertEq(vault.nonces(alice), 1);
        assertEq(vault.balances(alice), 2 ether);
    }

    function test_revertingRecipient_revertsWholeCall_stateUnchanged() public {
        RevertingRecipient r = new RevertingRecipient();
        _deposit(alice, 3 ether);
        IAndxVault.Withdraw memory a = _auth(alice, address(r), 1 ether, 0, block.timestamp);
        bytes memory sig = _signAuth(alicePk, a);
        vm.expectRevert(AndxVault.TransferFailed.selector);
        vault.withdraw(a, sig);
        assertEq(vault.balances(alice), 3 ether);
        assertEq(vault.nonces(alice), 0);
        assertEq(vault.totalLiability(), 3 ether);
        assertEq(address(vault).balance, 3 ether);
    }
}
