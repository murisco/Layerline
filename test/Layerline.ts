import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { network } from 'hardhat';
import { keccak256, stringToBytes } from 'viem';

void describe('Layerline confidential reinsurance treaty', async function () {
  const { fhevm, viem } = await network.create();
  const publicClient = await viem.getPublicClient();
  const [cedent, reinsurerA, reinsurerB, reinsurerC, adjuster, auditor, stranger] =
    await viem.getWalletClients();

  async function encrypt(value: number, contractAddress: `0x${string}`, userAddress: `0x${string}`) {
    return fhevm.helpers.encryptUint64({ value: BigInt(value), contractAddress, userAddress });
  }

  async function decrypt(handle: `0x${string}`, contractAddress: `0x${string}`, userAddress: `0x${string}`) {
    return fhevm.helpers.decryptUint64({ euint64: handle, contractAddress, userAddress });
  }

  async function encrypt16(value: number, contractAddress: `0x${string}`, userAddress: `0x${string}`) {
    return fhevm.helpers.encryptUint16({ value, contractAddress, userAddress });
  }

  async function decrypt16(handle: `0x${string}`, contractAddress: `0x${string}`, userAddress: `0x${string}`) {
    return fhevm.helpers.decryptUint16({ euint16: handle, contractAddress, userAddress });
  }

  async function settleClaim(layerline: any, treatyId: bigint, claimId: bigint, amount: number, label: string) {
    const claim = await encrypt(amount, layerline.address, adjuster.account.address);
    await layerline.write.calculateClaim(
      [treatyId, claimId, keccak256(stringToBytes(label)), claim.externalEuint64, claim.inputProof],
      { account: adjuster.account },
    );
    for (const reinsurer of [reinsurerA, reinsurerB, reinsurerC]) {
      await layerline.write.settleClaimShare([treatyId, claimId, reinsurer.account.address], {
        account: adjuster.account,
      });
    }
    await layerline.write.finaliseClaim([treatyId, claimId], { account: adjuster.account });
    for (const reinsurer of [reinsurerA, reinsurerB, reinsurerC]) {
      await layerline.write.recordPremiumShare([treatyId, claimId, reinsurer.account.address], {
        account: adjuster.account,
      });
    }
  }

  async function deployPlacedTreaty() {
    const token = await viem.deployContract('MockConfidentialToken');
    const layerline = await viem.deployContract('Layerline', [token.address]);

    const retention = await encrypt(250, layerline.address, cedent.account.address);
    const layerLimit = await encrypt(1_000, layerline.address, cedent.account.address);
    const aggregateLimit = await encrypt(1_500, layerline.address, cedent.account.address);
    const premiumBps = await encrypt16(1_000, layerline.address, cedent.account.address);

    const createHash = await layerline.write.createTreaty(
      [
        adjuster.account.address,
        auditor.account.address,
        [reinsurerA.account.address, reinsurerB.account.address, reinsurerC.account.address],
        retention.externalEuint64,
        retention.inputProof,
        layerLimit.externalEuint64,
        layerLimit.inputProof,
        aggregateLimit.externalEuint64,
        aggregateLimit.inputProof,
        premiumBps.externalEuint16,
        premiumBps.inputProof,
      ],
      { account: cedent.account },
    );
    await publicClient.waitForTransactionReceipt({ hash: createHash });
    const treatyId = 1n;

    const shares = [5_000, 3_000, 2_000];
    const collateral = [500, 300, 200];
    const reinsurers = [reinsurerA, reinsurerB, reinsurerC];
    const operatorUntil = Math.floor(Date.now() / 1000) + 86_400;

    for (let i = 0; i < reinsurers.length; i++) {
      const reinsurer = reinsurers[i];
      await token.write.mint([reinsurer.account.address, BigInt(collateral[i])]);
      await token.write.setOperator([layerline.address, operatorUntil], { account: reinsurer.account });

      const share = await encrypt16(shares[i], layerline.address, reinsurer.account.address);
      await layerline.write.submitShare([treatyId, share.externalEuint16, share.inputProof], {
        account: reinsurer.account,
      });

      const amount = await encrypt(collateral[i], layerline.address, reinsurer.account.address);
      await layerline.write.submitCollateral([treatyId, amount.externalEuint64, amount.inputProof], {
        account: reinsurer.account,
      });
    }

    await layerline.write.submitPlacement([treatyId], { account: cedent.account });
    const { clearValue: placed, checkSignaturesArgs } =
      await fhevm.helpers.decryptPublicBoolWithSignatures({
        ebool: await layerline.read.placementBit([treatyId]),
      });
    assert.equal(placed, true);
    await layerline.write.finalisePlacement(
      [
        treatyId,
        placed,
        checkSignaturesArgs.abiEncodedCleartexts,
        checkSignaturesArgs.decryptionProof,
      ],
      { account: stranger.account },
    );

    return { token, layerline, treatyId };
  }

  void it('places a treaty only when encrypted shares total 100% and collateral covers the layer', async function () {
    const { layerline, treatyId } = await deployPlacedTreaty();
    const parties = await layerline.read.treatyParties([treatyId]);
    assert.equal(parties[3], 2); // Placed

    const terms = await layerline.read.treatyTerms([treatyId]);
    assert.equal(await decrypt(terms[0], layerline.address, cedent.account.address), 250n);
    assert.equal(await decrypt(terms[1], layerline.address, cedent.account.address), 1_000n);
    assert.equal(await decrypt(terms[5], layerline.address, cedent.account.address), 1_000n);

    const positionB = await layerline.read.positionOf([treatyId, reinsurerB.account.address]);
    assert.equal(await decrypt16(positionB[3], layerline.address, reinsurerB.account.address), 3_000);
    assert.equal(await decrypt(positionB[4], layerline.address, reinsurerB.account.address), 300n);
  });

  void it('denies decryption to a competing reinsurer and to a stranger', async function () {
    const { layerline, treatyId } = await deployPlacedTreaty();
    const positionB = await layerline.read.positionOf([treatyId, reinsurerB.account.address]);

    await assert.rejects(
      decrypt16(positionB[3], layerline.address, reinsurerA.account.address),
      /not authorized/i,
    );
    await assert.rejects(
      decrypt(positionB[4], layerline.address, stranger.account.address),
      /not authorized/i,
    );
  });

  void it('settles excess-of-loss claims, erodes aggregate limit and records reinstatement premium', async function () {
    const { token, layerline, treatyId } = await deployPlacedTreaty();

    await settleClaim(layerline, treatyId, 1n, 850, 'claim-1');

    const claim1State = await layerline.read.claimOf([treatyId, 1n]);
    assert.equal(await decrypt(claim1State[5], layerline.address, cedent.account.address), 600n);
    assert.equal(await decrypt(claim1State[6], layerline.address, cedent.account.address), 60n);

    const paymentB = await layerline.read.claimPaymentOf([treatyId, reinsurerB.account.address, 1n]);
    assert.equal(await decrypt(paymentB, layerline.address, reinsurerB.account.address), 180n);

    let terms = await layerline.read.treatyTerms([treatyId]);
    assert.equal(await decrypt(terms[3], layerline.address, cedent.account.address), 900n);
    assert.equal(await decrypt(terms[6], layerline.address, cedent.account.address), 600n);
    assert.equal(await decrypt(terms[7], layerline.address, cedent.account.address), 60n);

    const cedentBalance = await token.read.confidentialBalanceOf([cedent.account.address]);
    assert.equal(await decrypt(cedentBalance, token.address, cedent.account.address), 600n);

    // Second claim is capped by layer and remaining aggregate, then by the
    // collateral actually left. Actual recovery is 400, so remaining
    // aggregate falls from 900 to 500 rather than by the intended 900.
    await settleClaim(layerline, treatyId, 2n, 2_000, 'claim-2');

    const claim2State = await layerline.read.claimOf([treatyId, 2n]);
    assert.equal(await decrypt(claim2State[5], layerline.address, cedent.account.address), 400n);
    terms = await layerline.read.treatyTerms([treatyId]);
    assert.equal(await decrypt(terms[3], layerline.address, cedent.account.address), 500n);
    assert.equal(await decrypt(terms[6], layerline.address, cedent.account.address), 1_000n);

    const positionB = await layerline.read.positionOf([treatyId, reinsurerB.account.address]);
    assert.equal(await decrypt(positionB[4], layerline.address, reinsurerB.account.address), 0n);
    assert.equal(await decrypt(positionB[5], layerline.address, reinsurerB.account.address), 300n);
    assert.equal(await decrypt(positionB[6], layerline.address, reinsurerB.account.address), 30n);
  });

  void it('pays zero below retention and rejects claim replay', async function () {
    const { layerline, treatyId } = await deployPlacedTreaty();
    await settleClaim(layerline, treatyId, 7n, 100, 'small-claim');
    const state = await layerline.read.claimOf([treatyId, 7n]);
    assert.equal(await decrypt(state[5], layerline.address, cedent.account.address), 0n);
    const replay = await encrypt(100, layerline.address, adjuster.account.address);
    await assert.rejects(
      layerline.write.calculateClaim(
        [treatyId, 7n, keccak256(stringToBytes('small-claim')), replay.externalEuint64, replay.inputProof],
        { account: adjuster.account },
      ),
    );
  });

  void it('credits only actual collateral when a confidential transfer silently transfers zero', async function () {
    const token = await viem.deployContract('MockConfidentialToken');
    const layerline = await viem.deployContract('Layerline', [token.address]);
    const retention = await encrypt(250, layerline.address, cedent.account.address);
    const layerLimit = await encrypt(1_000, layerline.address, cedent.account.address);
    const aggregateLimit = await encrypt(1_500, layerline.address, cedent.account.address);
    const premiumBps = await encrypt16(1_000, layerline.address, cedent.account.address);

    await layerline.write.createTreaty(
      [
        adjuster.account.address,
        auditor.account.address,
        [reinsurerA.account.address, reinsurerB.account.address],
        retention.externalEuint64,
        retention.inputProof,
        layerLimit.externalEuint64,
        layerLimit.inputProof,
        aggregateLimit.externalEuint64,
        aggregateLimit.inputProof,
        premiumBps.externalEuint16,
        premiumBps.inputProof,
      ],
      { account: cedent.account },
    );

    // Reinsurer A has no token balance but requests 500 collateral.
    await token.write.setOperator(
      [layerline.address, Math.floor(Date.now() / 1000) + 86_400],
      { account: reinsurerA.account },
    );
    const requested = await encrypt(500, layerline.address, reinsurerA.account.address);
    await layerline.write.submitCollateral([1n, requested.externalEuint64, requested.inputProof], {
      account: reinsurerA.account,
    });

    const position = await layerline.read.positionOf([1n, reinsurerA.account.address]);
    assert.equal(await decrypt(position[4], layerline.address, reinsurerA.account.address), 0n);
  });
});
