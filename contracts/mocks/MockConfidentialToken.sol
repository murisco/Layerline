// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IConfidentialToken} from "../interfaces/IConfidentialToken.sol";

/// @notice Local test double for ERC-7984 silent-zero transfer behaviour.
/// @dev Test-only. On BSC testnet Layerline is wired to Zama's cUSDCMock.
contract MockConfidentialToken is IConfidentialToken, ZamaBscConfig {
    mapping(address => euint64) private _balances;
    mapping(address => mapping(address => uint48)) private _operators;

    event ConfidentialTransfer(address indexed from, address indexed to);
    event OperatorSet(address indexed holder, address indexed operator, uint48 until);

    function mint(address to, uint64 amount) external {
        euint64 current = _balanceOrZero(to);
        euint64 next = FHE.add(current, FHE.asEuint64(amount));
        _storeBalance(to, next);
    }

    function confidentialBalanceOf(address account) external view returns (euint64) {
        return _balances[account];
    }

    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred) {
        return _transfer(msg.sender, to, amount);
    }

    function confidentialTransfer(
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external returns (euint64 transferred) {
        return _transfer(msg.sender, to, FHE.fromExternal(encryptedAmount, inputProof));
    }

    function confidentialTransferFrom(
        address from,
        address to,
        euint64 amount
    ) external returns (euint64 transferred) {
        require(from == msg.sender || isOperator(from, msg.sender), "not operator");
        return _transfer(from, to, amount);
    }

    function confidentialTransferFrom(
        address from,
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external returns (euint64 transferred) {
        require(from == msg.sender || isOperator(from, msg.sender), "not operator");
        return _transfer(from, to, FHE.fromExternal(encryptedAmount, inputProof));
    }

    function setOperator(address operator, uint48 until) external {
        _operators[msg.sender][operator] = until;
        emit OperatorSet(msg.sender, operator, until);
    }

    function isOperator(address holder, address spender) public view returns (bool) {
        return _operators[holder][spender] >= block.timestamp;
    }

    function _transfer(address from, address to, euint64 amount) internal returns (euint64 transferred) {
        euint64 fromBalance = _balanceOrZero(from);
        transferred = FHE.select(FHE.ge(fromBalance, amount), amount, FHE.asEuint64(0));

        _storeBalance(from, FHE.sub(fromBalance, transferred));
        _storeBalance(to, FHE.add(_balanceOrZero(to), transferred));

        FHE.allowThis(transferred);
        FHE.allow(transferred, msg.sender);
        FHE.allow(transferred, from);
        FHE.allow(transferred, to);
        emit ConfidentialTransfer(from, to);
    }

    function _balanceOrZero(address account) internal returns (euint64) {
        euint64 balance = _balances[account];
        if (!FHE.isInitialized(balance)) {
            balance = FHE.asEuint64(0);
            _storeBalance(account, balance);
        }
        return balance;
    }

    function _storeBalance(address account, euint64 balance) internal {
        _balances[account] = balance;
        FHE.allowThis(balance);
        FHE.allow(balance, account);
    }
}
