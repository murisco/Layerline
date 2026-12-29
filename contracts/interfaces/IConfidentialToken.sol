// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

/// @notice Minimal ERC-7984 surface used by Layerline.
/// @dev Confidential transfers may transfer zero instead of reverting when the
/// sender balance is insufficient. Callers must account only for the returned
/// actual amount, never for the requested amount.
interface IConfidentialToken {
    function confidentialBalanceOf(address account) external view returns (euint64);

    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred);

    function confidentialTransfer(
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external returns (euint64 transferred);

    function confidentialTransferFrom(
        address from,
        address to,
        euint64 amount
    ) external returns (euint64 transferred);

    function confidentialTransferFrom(
        address from,
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external returns (euint64 transferred);

    function setOperator(address operator, uint48 until) external;

    function isOperator(address holder, address spender) external view returns (bool);
}
