import assert from 'node:assert/strict';
import { network } from 'hardhat';
import { keccak256, stringToBytes } from 'viem';

/**
 * LOCAL ONLY fallback proof for Layerline.
 *
 * This runs the full confidential treaty lifecycle on Hardhat's in-process
 * FHEVM network (chain 31337) with MockConfidentialToken. It sends nothing
 * to BSC testnet or mainnet, uses no real funds, and does NOT create an
 * onchain BSC treaty. (Demo treaty 1 was seeded on BSC testnet on
 * 2026-12-29; this local run remains the decrypted-amounts proof. See
 * docs/FALLBACK-PROOF.md and docs/BSC-TESTNET-SEEDING.md.)
 *
 * Run: npx hardhat run scripts/local-demo.ts
 *
 * Demo terms mirror the BSC seed terms (docs/BSC-TESTNET-SEEDING.md),
 * in plain demo units instead of 6-decimal cUSDCMock base units:
 * retention 250, layer limit 1,000, aggregate limit 1,500,
 * reinstatement premium 1,000 bps, shares 5,000/3,000/2,000 bps,
 * collateral 750/450/300, claim 1 = 850, claim 2 = 2,000.
 */

const LOCAL_CHAIN_ID = 31337;

function log(step: string, detail: string) {
  console.log(`[LOCAL] ${step}: ${detail}`);
}

async function expectAclDenial(label: string, attempt: () => Promise<unknown>) {
  try {
    await attempt();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    assert.match(message, /not authorized/i, `${label}: unexpected error: ${message}`);
    log('ACL denial', `${label} -> denied (${message.split('\n')[0]})`);
    return;
  }
  assert.fail(`${label}: decryption unexpectedly succeeded`);
}

async function main() {
  const { fhevm, viem } = await network.create();
  const publicClient = await viem.getPublicClient();
  const chainId = await publicClient.getChainId();
  if (chainId !== LOCAL_CHAIN_ID) {
    throw new Error(
      `Refusing to run local demo on chain ${chainId}. ` +
        `This script is LOCAL ONLY (Hardhat in-process chain ${LOCAL_CHAIN_ID}); ` +
        `no transaction was sent. Run it without --network.`,
    );
  }

  const [cedent, reinsurerA, reinsurerB, reinsurerC, adjuster, auditor, stranger] =
    await viem.getWalletClients();
  const reinsurers = [reinsurerA, reinsurerB, reinsurerC];
  const labels = ['A', 'B', 'C'];
  const shares = [5_000, 3_000, 2_000];
  const collateral = [750, 450, 300];

  console.log('=== Layerline LOCAL fallback proof (Hardhat FHEVM, chain 31337) ===');
  console.log('[LOCAL] Not BSC testnet. Not mainnet. No real funds. No onchain treaty is created by this run.');

  const encrypt = (value: number, contractAddress: `0x${string}`, userAddress: `0x${string}`) =>
    fhevm.helpers.encryptUint64({ value: BigInt(value), contractAddress, userAddress });
  const encrypt16 = (value: number, contractAddress: `0x${string}`, userAddress: `0x${string}`) =>
    fhevm.helpers.encryptUint16({ value, contractAddress, userAddress });
  const decrypt = (handle: `0x${string}`, contractAddress: `0x${string}`, userAddress: `0x${string}`) =>
    fhevm.helpers.decryptUint64({ euint64: handle, contractAddress, userAddress });
  const decrypt16 = (handle: `0x${string}`, contractAddress: `0x${string}`, userAddress: `0x${string}`) =>
    fhevm.helpers.decryptUint16({ euint16: handle, contractAddress, userAddress });

  // --- Deploy locally -------------------------------------------------------
  const token = await viem.deployContract('MockConfidentialToken');
  const layerline = await viem.deployContract('Layerline', [token.address]);
  log('deploy', `MockConfidentialToken=${token.address} Layerline=${layerline.address}`);

  // --- Treaty creation with encrypted terms ---------------------------------
  const retention = await encrypt(250, layerline.address, cedent.account.address);
  const layerLimit = await encrypt(1_000, layerline.address, cedent.account.address);
  const aggregateLimit = await encrypt(1_500, layerline.address, cedent.account.address);
  const premiumBps = await encrypt16(1_000, layerline.address, cedent.account.address);

  await layerline.write.createTreaty(
    [
      adjuster.account.address,
      auditor.account.address,
      reinsurers.map((r) => r.account.address),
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
  const treatyId = 1n;
  log('treaty', 'created treatyId=1 with encrypted retention=250 layer=1000 aggregate=1500 premiumBps=1000');

  // --- Encrypted shares + collateral ----------------------------------------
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
    log('placement input', `reinsurer ${labels[i]} submitted encrypted share=${shares[i]}bps collateral=${collateral[i]}`);
  }

  // --- Placement: only the placed bit is public ------------------------------
  await layerline.write.submitPlacement([treatyId], { account: cedent.account });
  const { clearValue: placed, checkSignaturesArgs } =
    await fhevm.helpers.decryptPublicBoolWithSignatures({
      ebool: await layerline.read.placementBit([treatyId]),
    });
  assert.equal(placed, true);
  await layerline.write.finalisePlacement(
    [treatyId, placed, checkSignaturesArgs.abiEncodedCleartexts, checkSignaturesArgs.decryptionProof],
    { account: stranger.account },
  );
  const parties = await layerline.read.treatyParties([treatyId]);
  assert.equal(parties[3], 2); // TreatyStatus.Placed
  log('placement', 'public placed bit=true, status=Placed (shares total 10000bps, collateral 1500 >= layer 1000)');

  // Authorised reads: cedent sees terms, reinsurer B sees only its own position.
  let terms = await layerline.read.treatyTerms([treatyId]);
  assert.equal(await decrypt(terms[0], layerline.address, cedent.account.address), 250n);
  assert.equal(await decrypt(terms[1], layerline.address, cedent.account.address), 1_000n);
  assert.equal(await decrypt(terms[2], layerline.address, cedent.account.address), 1_500n);
  assert.equal(await decrypt(terms[3], layerline.address, cedent.account.address), 1_500n);
  assert.equal(await decrypt(terms[5], layerline.address, cedent.account.address), 1_500n);
  const positionB0 = await layerline.read.positionOf([treatyId, reinsurerB.account.address]);
  assert.equal(await decrypt16(positionB0[3], layerline.address, reinsurerB.account.address), 3_000);
  assert.equal(await decrypt(positionB0[4], layerline.address, reinsurerB.account.address), 450n);
  log('authorised decrypt', 'cedent retention=250 layer=1000 aggregate=1500 remaining=1500 totalCollateral=1500; reinsurer B own share=3000bps collateral=450');

  const solvent0 = await fhevm.helpers.decryptBool({
    ebool: await layerline.read.solvencyBit([treatyId]),
    contractAddress: layerline.address,
    userAddress: auditor.account.address,
  });
  assert.equal(solvent0, true);
  log('auditor', 'solvency bit=true (auditor sees the bit, not the amounts)');

  // --- ACL denial -------------------------------------------------------------
  await expectAclDenial('reinsurer A decrypting reinsurer B share', () =>
    decrypt16(positionB0[3], layerline.address, reinsurerA.account.address),
  );
  await expectAclDenial('stranger decrypting reinsurer B collateral', () =>
    decrypt(positionB0[4], layerline.address, stranger.account.address),
  );
  await expectAclDenial('reinsurer A decrypting cedent retention', () =>
    decrypt(terms[0], layerline.address, reinsurerA.account.address),
  );
  const solvencyHandle = await layerline.read.solvencyBit([treatyId]);
  await expectAclDenial('stranger decrypting auditor solvency bit', () =>
    fhevm.helpers.decryptBool({
      ebool: solvencyHandle,
      contractAddress: layerline.address,
      userAddress: stranger.account.address,
    }),
  );

  // --- Claim settlement (phased) + aggregate erosion --------------------------
  async function settleClaim(claimId: bigint, amount: number, label: string) {
    const claim = await encrypt(amount, layerline.address, adjuster.account.address);
    await layerline.write.calculateClaim(
      [treatyId, claimId, keccak256(stringToBytes(label)), claim.externalEuint64, claim.inputProof],
      { account: adjuster.account },
    );
    for (const reinsurer of reinsurers) {
      await layerline.write.settleClaimShare([treatyId, claimId, reinsurer.account.address], {
        account: adjuster.account,
      });
    }
    await layerline.write.finaliseClaim([treatyId, claimId], { account: adjuster.account });
    for (const reinsurer of reinsurers) {
      await layerline.write.recordPremiumShare([treatyId, claimId, reinsurer.account.address], {
        account: adjuster.account,
      });
    }
  }

  async function claimSummary(claimId: bigint) {
    const state = await layerline.read.claimOf([treatyId, claimId]);
    const recovery = await decrypt(state[5], layerline.address, cedent.account.address);
    const premium = await decrypt(state[6], layerline.address, cedent.account.address);
    const payments: bigint[] = [];
    for (const reinsurer of reinsurers) {
      const handle = await layerline.read.claimPaymentOf([treatyId, reinsurer.account.address, claimId]);
      payments.push(await decrypt(handle, layerline.address, reinsurer.account.address));
    }
    return { recovery, premium, payments };
  }

  // Claim 1: 850 - 250 retention = 600 recovery, split 300/180/120, premium 60.
  await settleClaim(1n, 850, 'layerline-local-demo-claim-1');
  const claim1 = await claimSummary(1n);
  assert.equal(claim1.recovery, 600n);
  assert.equal(claim1.premium, 60n);
  assert.deepEqual(claim1.payments, [300n, 180n, 120n]);
  terms = await layerline.read.treatyTerms([treatyId]);
  assert.equal(await decrypt(terms[3], layerline.address, cedent.account.address), 900n);
  assert.equal(await decrypt(terms[6], layerline.address, cedent.account.address), 600n);
  assert.equal(await decrypt(terms[7], layerline.address, cedent.account.address), 60n);
  const cedentBalance1 = await token.read.confidentialBalanceOf([cedent.account.address]);
  assert.equal(await decrypt(cedentBalance1, token.address, cedent.account.address), 600n);
  log('claim 1 settlement', 'claim=850 recovery=600 payments A/B/C=300/180/120 reinstatementPremium=60 cedentBalance=600');
  log('aggregate erosion', 'remainingAggregateLimit 1500 -> 900 after claim 1');

  // Claim 2: capped by remaining aggregate (900) and remaining collateral.
  // Recovery 900, split 450/270/180, premium 90, aggregate fully eroded.
  await settleClaim(2n, 2_000, 'layerline-local-demo-claim-2');
  const claim2 = await claimSummary(2n);
  assert.equal(claim2.recovery, 900n);
  assert.equal(claim2.premium, 90n);
  assert.deepEqual(claim2.payments, [450n, 270n, 180n]);
  terms = await layerline.read.treatyTerms([treatyId]);
  assert.equal(await decrypt(terms[3], layerline.address, cedent.account.address), 0n);
  assert.equal(await decrypt(terms[5], layerline.address, cedent.account.address), 0n);
  assert.equal(await decrypt(terms[6], layerline.address, cedent.account.address), 1_500n);
  assert.equal(await decrypt(terms[7], layerline.address, cedent.account.address), 150n);
  const cedentBalance2 = await token.read.confidentialBalanceOf([cedent.account.address]);
  assert.equal(await decrypt(cedentBalance2, token.address, cedent.account.address), 1_500n);

  const positionB = await layerline.read.positionOf([treatyId, reinsurerB.account.address]);
  assert.equal(await decrypt(positionB[4], layerline.address, reinsurerB.account.address), 0n);
  assert.equal(await decrypt(positionB[5], layerline.address, reinsurerB.account.address), 450n);
  assert.equal(await decrypt(positionB[6], layerline.address, reinsurerB.account.address), 45n);
  log('claim 2 settlement', 'claim=2000 recovery=900 (capped by remaining aggregate) payments A/B/C=450/270/180 reinstatementPremium=90 cedentBalance=1500');
  log('aggregate erosion', 'remainingAggregateLimit 900 -> 0 after claim 2; totalRecoveries=1500 premiumOwed=150; reinsurer B collateral=0 paidLosses=450 premiumReceivable=45');

  console.log('[LOCAL] PASS: placement, claim settlement, aggregate erosion and ACL denial all verified locally.');
  console.log('[LOCAL] Reminder: this is local proof only. Demo treaty 1 is seeded on BSC testnet; this run created nothing onchain.');
}

await main();
