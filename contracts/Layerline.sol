// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint16, euint64, externalEuint16, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IConfidentialToken} from "./interfaces/IConfidentialToken.sol";

/// @title Layerline
/// @notice Confidential excess-of-loss reinsurance treaty settlement.
/// @dev Treaty economics stay encrypted. Public observers see participants,
/// timing, treaty status and settlement events, but not retention, limits,
/// market shares, collateral, claim amounts or recoveries.
contract Layerline is ZamaBscConfig {
    enum TreatyStatus {
        Draft,
        PlacementSubmitted,
        Placed,
        Closed
    }

    struct Treaty {
        address cedent;
        address adjuster;
        address auditor;
        TreatyStatus status;
        euint64 retention;
        euint64 layerLimit;
        euint64 aggregateLimit;
        euint64 remainingAggregateLimit;
        euint16 reinstatementPremiumBps;
        euint64 totalCollateral;
        euint64 totalRecoveries;
        euint64 premiumOwed;
        ebool placed;
        ebool solvent;
        uint256 reinsurerCount;
        uint256 sharesSubmitted;
        uint256 collateralSubmitted;
        uint256 claimCount;
    }

    struct ReinsurerPosition {
        bool invited;
        bool shareSubmitted;
        bool collateralSubmitted;
        euint16 shareBps;
        euint64 collateral;
        euint64 paidLosses;
        euint64 premiumReceivable;
    }

    struct Claim {
        bool calculated;
        bool settled;
        bytes32 documentHash;
        euint64 claimAmount;
        euint64 intendedRecovery;
        euint64 actualRecovery;
        euint64 recovery;
        euint64 reinstatementPremium;
        ebool settledBit;
        uint256 sharesSettled;
    }

    IConfidentialToken public immutable token;
    uint256 public nextTreatyId = 1;

    mapping(uint256 => Treaty) private _treaties;
    mapping(uint256 => address[]) private _reinsurers;
    mapping(uint256 => mapping(address => ReinsurerPosition)) private _positions;
    mapping(uint256 => mapping(uint256 => Claim)) private _claims;
    mapping(uint256 => mapping(address => mapping(uint256 => euint64))) private _claimPayments;
    mapping(uint256 => mapping(address => mapping(uint256 => bool))) private _claimShareSettled;
    mapping(uint256 => mapping(address => mapping(uint256 => bool))) private _claimPremiumRecorded;

    event TreatyCreated(uint256 indexed treatyId, address indexed cedent, uint256 reinsurerCount);
    event ShareSubmitted(uint256 indexed treatyId, address indexed reinsurer);
    event CollateralSubmitted(uint256 indexed treatyId, address indexed reinsurer);
    event PlacementSubmitted(uint256 indexed treatyId);
    event TreatyPlaced(uint256 indexed treatyId, bool placed);
    event ClaimCalculated(uint256 indexed treatyId, uint256 indexed claimId, bytes32 documentHash);
    event ClaimShareSettled(uint256 indexed treatyId, uint256 indexed claimId, address indexed reinsurer);
    event ClaimSettled(uint256 indexed treatyId, uint256 indexed claimId, bytes32 documentHash);
    event TreatyClosed(uint256 indexed treatyId);

    error InvalidAddress();
    error InvalidReinsurerSet();
    error TreatyNotFound();
    error WrongStatus();
    error NotCedent();
    error NotAdjuster();
    error NotInvitedReinsurer();
    error AlreadySubmitted();
    error IncompletePlacement();
    error ClaimAlreadySettled();

    constructor(IConfidentialToken token_) {
        if (address(token_) == address(0)) revert InvalidAddress();
        token = token_;
    }

    /// @notice Create a treaty with encrypted economic terms.
    /// @dev Amounts use the confidential token's smallest unit. Shares and
    /// reinstatement premium use basis points.
    function createTreaty(
        address adjuster,
        address auditor,
        address[] calldata reinsurers,
        externalEuint64 encryptedRetention,
        bytes calldata retentionProof,
        externalEuint64 encryptedLayerLimit,
        bytes calldata layerLimitProof,
        externalEuint64 encryptedAggregateLimit,
        bytes calldata aggregateLimitProof,
        externalEuint16 encryptedReinstatementPremiumBps,
        bytes calldata reinstatementPremiumProof
    ) external returns (uint256 treatyId) {
        if (adjuster == address(0) || auditor == address(0)) revert InvalidAddress();
        if (reinsurers.length < 2 || reinsurers.length > 10) revert InvalidReinsurerSet();

        treatyId = nextTreatyId++;
        Treaty storage treaty = _treaties[treatyId];
        treaty.cedent = msg.sender;
        treaty.adjuster = adjuster;
        treaty.auditor = auditor;
        treaty.status = TreatyStatus.Draft;
        treaty.retention = FHE.fromExternal(encryptedRetention, retentionProof);
        treaty.layerLimit = FHE.fromExternal(encryptedLayerLimit, layerLimitProof);
        treaty.aggregateLimit = FHE.fromExternal(encryptedAggregateLimit, aggregateLimitProof);
        treaty.remainingAggregateLimit = treaty.aggregateLimit;
        treaty.reinstatementPremiumBps = FHE.fromExternal(
            encryptedReinstatementPremiumBps,
            reinstatementPremiumProof
        );
        treaty.totalCollateral = FHE.asEuint64(0);
        treaty.totalRecoveries = FHE.asEuint64(0);
        treaty.premiumOwed = FHE.asEuint64(0);
        treaty.reinsurerCount = reinsurers.length;

        for (uint256 i = 0; i < reinsurers.length; i++) {
            address reinsurer = reinsurers[i];
            if (reinsurer == address(0) || reinsurer == msg.sender || _positions[treatyId][reinsurer].invited) {
                revert InvalidReinsurerSet();
            }
            _reinsurers[treatyId].push(reinsurer);
            ReinsurerPosition storage position = _positions[treatyId][reinsurer];
            position.invited = true;
            position.shareBps = FHE.asEuint16(0);
            position.collateral = FHE.asEuint64(0);
            position.paidLosses = FHE.asEuint64(0);
            position.premiumReceivable = FHE.asEuint64(0);
            _allowPosition(treatyId, reinsurer);
        }

        _allowTreatyTerms(treatyId);
        emit TreatyCreated(treatyId, msg.sender, reinsurers.length);
    }

    function submitShare(
        uint256 treatyId,
        externalEuint16 encryptedShareBps,
        bytes calldata inputProof
    ) external {
        Treaty storage treaty = _treaty(treatyId);
        if (treaty.status != TreatyStatus.Draft) revert WrongStatus();
        ReinsurerPosition storage position = _position(treatyId, msg.sender);
        if (position.shareSubmitted) revert AlreadySubmitted();

        position.shareBps = FHE.fromExternal(encryptedShareBps, inputProof);
        position.shareSubmitted = true;
        treaty.sharesSubmitted++;
        _allowPosition(treatyId, msg.sender);
        emit ShareSubmitted(treatyId, msg.sender);
    }

    /// @notice Deposit confidential collateral. The reinsurer must first set
    /// Layerline as token operator. ERC-7984 operator approval is time-limited
    /// but unlimited in amount, so the frontend must warn users and use the
    /// shortest practical expiry. Only the token's returned actual amount is
    /// credited, which handles ERC-7984 silent-zero transfers safely.
    function submitCollateral(
        uint256 treatyId,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external {
        Treaty storage treaty = _treaty(treatyId);
        if (treaty.status != TreatyStatus.Draft) revert WrongStatus();
        ReinsurerPosition storage position = _position(treatyId, msg.sender);
        if (position.collateralSubmitted) revert AlreadySubmitted();

        euint64 requested = FHE.fromExternal(encryptedAmount, inputProof);
        FHE.allowThis(requested);
        FHE.allowTransient(requested, address(token));
        euint64 actual = token.confidentialTransferFrom(msg.sender, address(this), requested);

        position.collateral = actual;
        position.collateralSubmitted = true;
        treaty.collateralSubmitted++;
        treaty.totalCollateral = FHE.add(treaty.totalCollateral, actual);

        _allowPosition(treatyId, msg.sender);
        _allowTreatyTerms(treatyId);
        emit CollateralSubmitted(treatyId, msg.sender);
    }

    /// @notice Compute the public placement bit without revealing shares or
    /// collateral. The bit is publicly decryptable after this call.
    function submitPlacement(uint256 treatyId) external {
        Treaty storage treaty = _treaty(treatyId);
        if (msg.sender != treaty.cedent) revert NotCedent();
        if (treaty.status != TreatyStatus.Draft) revert WrongStatus();
        if (
            treaty.sharesSubmitted != treaty.reinsurerCount ||
            treaty.collateralSubmitted != treaty.reinsurerCount
        ) revert IncompletePlacement();

        euint16 shareTotal = FHE.asEuint16(0);
        address[] storage reinsurers = _reinsurers[treatyId];
        for (uint256 i = 0; i < reinsurers.length; i++) {
            shareTotal = FHE.add(shareTotal, _positions[treatyId][reinsurers[i]].shareBps);
        }

        ebool sharesComplete = FHE.eq(shareTotal, FHE.asEuint16(10_000));
        ebool collateralComplete = FHE.ge(treaty.totalCollateral, treaty.layerLimit);
        treaty.placed = FHE.and(sharesComplete, collateralComplete);
        treaty.solvent = collateralComplete;
        treaty.status = TreatyStatus.PlacementSubmitted;

        FHE.allowThis(treaty.placed);
        FHE.makePubliclyDecryptable(treaty.placed);
        FHE.allowThis(treaty.solvent);
        FHE.allow(treaty.solvent, treaty.auditor);
        emit PlacementSubmitted(treatyId);
    }

    /// @notice Record the publicly decrypted placement result after verifying
    /// the KMS decryption proof on-chain. Anyone may relay the proof; the
    /// caller cannot forge or change the placement bit.
    function finalisePlacement(
        uint256 treatyId,
        bool placed,
        bytes calldata abiEncodedCleartexts,
        bytes calldata decryptionProof
    ) external {
        Treaty storage treaty = _treaty(treatyId);
        if (treaty.status != TreatyStatus.PlacementSubmitted) revert WrongStatus();
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(treaty.placed);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        require(abi.decode(abiEncodedCleartexts, (bool)) == placed, "placement mismatch");
        treaty.status = placed ? TreatyStatus.Placed : TreatyStatus.Draft;
        emit TreatyPlaced(treatyId, placed);
    }

    /// @notice Phase 1: calculate the intended recovery for an approved claim.
    /// @dev Settlement is deliberately phased. FHEVM has per-transaction
    /// homomorphic-computation depth limits, so one transaction must not try
    /// to calculate every reinsurer payment, premium share and transfer.
    function calculateClaim(
        uint256 treatyId,
        uint256 claimId,
        bytes32 documentHash,
        externalEuint64 encryptedClaimAmount,
        bytes calldata inputProof
    ) external {
        Treaty storage treaty = _treaty(treatyId);
        if (msg.sender != treaty.adjuster) revert NotAdjuster();
        if (treaty.status != TreatyStatus.Placed) revert WrongStatus();
        Claim storage claim = _claims[treatyId][claimId];
        if (claim.calculated) revert ClaimAlreadySettled();

        euint64 claimAmount = FHE.fromExternal(encryptedClaimAmount, inputProof);
        euint64 excess = FHE.select(
            FHE.gt(claimAmount, treaty.retention),
            FHE.sub(claimAmount, treaty.retention),
            FHE.asEuint64(0)
        );
        euint64 intendedRecovery = FHE.min(excess, treaty.layerLimit);
        intendedRecovery = FHE.min(intendedRecovery, treaty.remainingAggregateLimit);

        claim.calculated = true;
        claim.documentHash = documentHash;
        claim.claimAmount = claimAmount;
        claim.intendedRecovery = intendedRecovery;
        claim.actualRecovery = FHE.asEuint64(0);
        claim.recovery = FHE.asEuint64(0);
        claim.reinstatementPremium = FHE.asEuint64(0);

        FHE.allowThis(claim.claimAmount);
        FHE.allow(claim.claimAmount, treaty.cedent);
        FHE.allow(claim.claimAmount, treaty.adjuster);
        FHE.allowThis(claim.intendedRecovery);
        FHE.allow(claim.intendedRecovery, treaty.cedent);
        FHE.allowThis(claim.actualRecovery);
        FHE.allow(claim.actualRecovery, treaty.cedent);
        FHE.allowThis(claim.recovery);
        FHE.allow(claim.recovery, treaty.cedent);
        FHE.allowThis(claim.reinstatementPremium);
        FHE.allow(claim.reinstatementPremium, treaty.cedent);
        emit ClaimCalculated(treatyId, claimId, documentHash);
    }

    /// @notice Phase 2: settle one reinsurer's share in its own transaction.
    function settleClaimShare(uint256 treatyId, uint256 claimId, address reinsurer) external {
        Treaty storage treaty = _treaty(treatyId);
        if (treaty.status != TreatyStatus.Placed) revert WrongStatus();
        Claim storage claim = _claims[treatyId][claimId];
        if (!claim.calculated || claim.settled) revert WrongStatus();
        if (_claimShareSettled[treatyId][reinsurer][claimId]) revert AlreadySubmitted();

        ReinsurerPosition storage position = _position(treatyId, reinsurer);
        euint64 sharePayment = FHE.div(FHE.mul(claim.intendedRecovery, position.shareBps), 10_000);
        euint64 actualPayment = FHE.min(sharePayment, position.collateral);

        position.collateral = FHE.sub(position.collateral, actualPayment);
        position.paidLosses = FHE.add(position.paidLosses, actualPayment);
        claim.actualRecovery = FHE.add(claim.actualRecovery, actualPayment);
        _claimPayments[treatyId][reinsurer][claimId] = actualPayment;
        _claimShareSettled[treatyId][reinsurer][claimId] = true;
        claim.sharesSettled++;

        FHE.allowThis(actualPayment);
        FHE.allow(actualPayment, reinsurer);
        FHE.allowThis(claim.actualRecovery);
        FHE.allow(claim.actualRecovery, treaty.cedent);
        _allowPosition(treatyId, reinsurer);
        emit ClaimShareSettled(treatyId, claimId, reinsurer);
    }

    /// @notice Phase 3: erode aggregate limit by actual payments, calculate
    /// reinstatement premium and transfer recovery to the cedent.
    function finaliseClaim(uint256 treatyId, uint256 claimId) external {
        Treaty storage treaty = _treaty(treatyId);
        if (msg.sender != treaty.adjuster) revert NotAdjuster();
        if (treaty.status != TreatyStatus.Placed) revert WrongStatus();
        Claim storage claim = _claims[treatyId][claimId];
        if (!claim.calculated || claim.settled) revert WrongStatus();
        if (claim.sharesSettled != treaty.reinsurerCount) revert IncompletePlacement();

        euint64 actualRecovery = claim.actualRecovery;
        treaty.remainingAggregateLimit = FHE.sub(treaty.remainingAggregateLimit, actualRecovery);
        treaty.totalCollateral = FHE.sub(treaty.totalCollateral, actualRecovery);
        treaty.totalRecoveries = FHE.add(treaty.totalRecoveries, actualRecovery);

        euint64 reinstatementPremium = FHE.div(
            FHE.mul(actualRecovery, treaty.reinstatementPremiumBps),
            10_000
        );
        treaty.premiumOwed = FHE.add(treaty.premiumOwed, reinstatementPremium);

        FHE.allowThis(actualRecovery);
        FHE.allowTransient(actualRecovery, address(token));
        euint64 transferred = token.confidentialTransfer(treaty.cedent, actualRecovery);

        claim.settled = true;
        claim.recovery = transferred;
        claim.reinstatementPremium = reinstatementPremium;
        claim.settledBit = FHE.asEbool(true);
        treaty.claimCount++;
        treaty.solvent = FHE.ge(treaty.totalCollateral, treaty.remainingAggregateLimit);

        FHE.allowThis(claim.recovery);
        FHE.allow(claim.recovery, treaty.cedent);
        FHE.allowThis(claim.reinstatementPremium);
        FHE.allow(claim.reinstatementPremium, treaty.cedent);
        FHE.allowThis(claim.settledBit);
        FHE.makePubliclyDecryptable(claim.settledBit);
        FHE.allowThis(treaty.solvent);
        FHE.allow(treaty.solvent, treaty.auditor);
        _allowTreatyTerms(treatyId);
        emit ClaimSettled(treatyId, claimId, claim.documentHash);
    }

    /// @notice Phase 4: record one reinsurer's reinstatement-premium share.
    function recordPremiumShare(uint256 treatyId, uint256 claimId, address reinsurer) external {
        Claim storage claim = _claims[treatyId][claimId];
        if (!claim.settled) revert WrongStatus();
        if (_claimPremiumRecorded[treatyId][reinsurer][claimId]) revert AlreadySubmitted();
        ReinsurerPosition storage position = _position(treatyId, reinsurer);
        euint64 premiumShare = FHE.div(FHE.mul(claim.reinstatementPremium, position.shareBps), 10_000);
        position.premiumReceivable = FHE.add(position.premiumReceivable, premiumShare);
        _claimPremiumRecorded[treatyId][reinsurer][claimId] = true;
        _allowPosition(treatyId, reinsurer);
    }

    function closeTreaty(uint256 treatyId) external {
        Treaty storage treaty = _treaty(treatyId);
        if (msg.sender != treaty.cedent) revert NotCedent();
        if (treaty.status != TreatyStatus.Placed) revert WrongStatus();
        treaty.status = TreatyStatus.Closed;
        emit TreatyClosed(treatyId);
    }

    function treatyParties(uint256 treatyId)
        external
        view
        returns (address cedent, address adjuster, address auditor, TreatyStatus status)
    {
        Treaty storage treaty = _treatyView(treatyId);
        return (treaty.cedent, treaty.adjuster, treaty.auditor, treaty.status);
    }

    function reinsurersOf(uint256 treatyId) external view returns (address[] memory) {
        _treatyView(treatyId);
        return _reinsurers[treatyId];
    }

    function treatyTerms(uint256 treatyId)
        external
        view
        returns (
            euint64 retention,
            euint64 layerLimit,
            euint64 aggregateLimit,
            euint64 remainingAggregateLimit,
            euint16 reinstatementPremiumBps,
            euint64 totalCollateral,
            euint64 totalRecoveries,
            euint64 premiumOwed
        )
    {
        Treaty storage treaty = _treatyView(treatyId);
        return (
            treaty.retention,
            treaty.layerLimit,
            treaty.aggregateLimit,
            treaty.remainingAggregateLimit,
            treaty.reinstatementPremiumBps,
            treaty.totalCollateral,
            treaty.totalRecoveries,
            treaty.premiumOwed
        );
    }

    function placementBit(uint256 treatyId) external view returns (ebool) {
        return _treatyView(treatyId).placed;
    }

    function solvencyBit(uint256 treatyId) external view returns (ebool) {
        return _treatyView(treatyId).solvent;
    }

    function positionOf(uint256 treatyId, address reinsurer)
        external
        view
        returns (
            bool invited,
            bool shareSubmitted,
            bool collateralSubmitted,
            euint16 shareBps,
            euint64 collateral,
            euint64 paidLosses,
            euint64 premiumReceivable
        )
    {
        _treatyView(treatyId);
        ReinsurerPosition storage position = _positions[treatyId][reinsurer];
        return (
            position.invited,
            position.shareSubmitted,
            position.collateralSubmitted,
            position.shareBps,
            position.collateral,
            position.paidLosses,
            position.premiumReceivable
        );
    }

    function claimOf(uint256 treatyId, uint256 claimId)
        external
        view
        returns (
            bool settled,
            bytes32 documentHash,
            euint64 claimAmount,
            euint64 intendedRecovery,
            euint64 actualRecovery,
            euint64 recovery,
            euint64 reinstatementPremium,
            ebool settledBit
        )
    {
        _treatyView(treatyId);
        Claim storage claim = _claims[treatyId][claimId];
        return (
            claim.settled,
            claim.documentHash,
            claim.claimAmount,
            claim.intendedRecovery,
            claim.actualRecovery,
            claim.recovery,
            claim.reinstatementPremium,
            claim.settledBit
        );
    }

    function claimPaymentOf(uint256 treatyId, address reinsurer, uint256 claimId)
        external
        view
        returns (euint64)
    {
        _treatyView(treatyId);
        return _claimPayments[treatyId][reinsurer][claimId];
    }

    function _treaty(uint256 treatyId) internal view returns (Treaty storage treaty) {
        treaty = _treaties[treatyId];
        if (treaty.cedent == address(0)) revert TreatyNotFound();
    }

    function _treatyView(uint256 treatyId) internal view returns (Treaty storage treaty) {
        treaty = _treaties[treatyId];
        if (treaty.cedent == address(0)) revert TreatyNotFound();
    }

    function _position(uint256 treatyId, address reinsurer)
        internal
        view
        returns (ReinsurerPosition storage position)
    {
        position = _positions[treatyId][reinsurer];
        if (!position.invited) revert NotInvitedReinsurer();
    }

    function _allowTreatyTerms(uint256 treatyId) internal {
        Treaty storage treaty = _treaties[treatyId];
        FHE.allowThis(treaty.retention);
        FHE.allow(treaty.retention, treaty.cedent);
        FHE.allowThis(treaty.layerLimit);
        FHE.allow(treaty.layerLimit, treaty.cedent);
        FHE.allowThis(treaty.aggregateLimit);
        FHE.allow(treaty.aggregateLimit, treaty.cedent);
        FHE.allowThis(treaty.remainingAggregateLimit);
        FHE.allow(treaty.remainingAggregateLimit, treaty.cedent);
        FHE.allowThis(treaty.reinstatementPremiumBps);
        FHE.allow(treaty.reinstatementPremiumBps, treaty.cedent);
        FHE.allowThis(treaty.totalCollateral);
        FHE.allow(treaty.totalCollateral, treaty.cedent);
        FHE.allowThis(treaty.totalRecoveries);
        FHE.allow(treaty.totalRecoveries, treaty.cedent);
        FHE.allowThis(treaty.premiumOwed);
        FHE.allow(treaty.premiumOwed, treaty.cedent);
    }

    function _allowPosition(uint256 treatyId, address reinsurer) internal {
        ReinsurerPosition storage position = _positions[treatyId][reinsurer];
        FHE.allowThis(position.shareBps);
        FHE.allow(position.shareBps, reinsurer);
        FHE.allowThis(position.collateral);
        FHE.allow(position.collateral, reinsurer);
        FHE.allowThis(position.paidLosses);
        FHE.allow(position.paidLosses, reinsurer);
        FHE.allowThis(position.premiumReceivable);
        FHE.allow(position.premiumReceivable, reinsurer);
    }
}
