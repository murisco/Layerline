/**
 * Authorised user-decryption proof for seeded Layerline treaty 1 on
 * BSC testnet (chain 97 only). Sends NO transaction and moves no funds:
 * it reads ciphertext handles from the deployed contract, signs Zama
 * legacy decryption permits locally with the disposable demo role keys
 * (git-ignored `.env` / `.layerline-seed-wallets.json`, never printed),
 * and asks the Zama testnet relayer to user-decrypt each role's own
 * values. It also attempts real decrypts that must be DENIED
 * (competing reinsurer, fresh stranger) and fails if any succeeds.
 *
 *   node scripts/decrypt-proof.mjs
 *
 * Expected values are the public demo terms in
 * docs/deployment-bsc-testnet.json after demo claim 1 settled
 * (claim $850, recovery $600, premium $60; cUSDCMock 6 decimals).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Agent, ProxyAgent, setGlobalDispatcher } from 'undici';
import {
  createPublicClient,
  getAddress,
  http,
  parseAbi,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { bscTestnet as bscTestnetChain, sepolia as sepoliaChain } from 'viem/chains';
import { bscTestnet as fhevmBscTestnet, sepolia as fhevmSepolia } from '@fhevm/sdk/chains';
import {
  createFhevmClient,
  hasFhevmRuntimeConfig,
  setFhevmRuntimeConfig,
} from '@fhevm/sdk/viem';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LAYERLINE = '0x10b28B3D4eF0938e27DC855E68B58494CF727992';
const TREATY_ID = 1n;
const CLAIM_ID = 1n;
const D = 1_000_000n; // cUSDCMock base units per dollar

// Node fetch defaults to a five-minute headers timeout; the Zama testnet
// relayer can hold a request longer. Same dispatcher setup as the seed.
const proxyUrl = process.env.HTTPS_PROXY || process.env.https_proxy;
const dispatcherOptions = {
  headersTimeout: 3_600_000,
  bodyTimeout: 3_600_000,
  connectTimeout: 30_000,
};
setGlobalDispatcher(
  proxyUrl
    ? new ProxyAgent({ uri: proxyUrl, ...dispatcherOptions })
    : new Agent(dispatcherOptions),
);

function scrub(err) {
  const raw =
    err && typeof err === 'object' && 'shortMessage' in err
      ? `${err.name}: ${err.shortMessage}`
      : err instanceof Error
        ? `${err.name}: ${err.message.split('\n')[0]}`
        : String(err);
  // Never echo a 64-hex string from an error: handles are public, keys are not.
  return raw.replace(/0x[0-9a-fA-F]{64}/g, '0x<redacted-64hex>').slice(0, 600);
}

function readEnvFile() {
  const out = {};
  const path = resolve(root, '.env');
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = line.trim().match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

const env = { ...readEnvFile(), ...process.env };
const record = JSON.parse(readFileSync(resolve(root, 'docs/deployment-bsc-testnet.json'), 'utf8'));
if (getAddress(record.layerline) !== getAddress(LAYERLINE)) throw new Error('deployment record contract mismatch');
if (record.chainId !== 97 || String(record.treatyId) !== '1') throw new Error('deployment record is not treaty 1 on chain 97');

const seedWallets = JSON.parse(readFileSync(resolve(root, '.layerline-seed-wallets.json'), 'utf8'));
if (seedWallets.chainId !== 97) throw new Error('seed wallets file is not chain 97');

function accountFor(label, privateKey, expectedAddress) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey ?? '')) throw new Error(`missing/invalid demo key for ${label} (value not printed)`);
  const account = privateKeyToAccount(privateKey);
  if (getAddress(account.address) !== getAddress(expectedAddress)) {
    throw new Error(`${label} key does not match deployment record address ${expectedAddress}`);
  }
  return account;
}

const accounts = {
  cedent: accountFor('cedent', env.BSC_TESTNET_PRIVATE_KEY, record.parties.cedent),
  adjuster: accountFor('adjuster', seedWallets.wallets.adjuster?.privateKey, record.parties.adjuster),
  auditor: accountFor('auditor', seedWallets.wallets.auditor?.privateKey, record.parties.auditor),
};
for (const r of record.parties.reinsurers) {
  accounts[r.label] = accountFor(r.label, seedWallets.wallets[r.label]?.privateKey, r.address);
}
// Fresh stranger: generated in memory only, never saved or printed.
const stranger = privateKeyToAccount(generatePrivateKey());

const rpcUrl = env.BSC_TESTNET_RPC_URL?.trim() || 'https://data-seed-prebsc-1-s1.bnbchain.org:8545';
const publicClient = createPublicClient({ chain: bscTestnetChain, transport: http(rpcUrl) });
const chainId = await publicClient.getChainId();
if (chainId !== 97) throw new Error(`Refusing: RPC reported chain ${chainId}, expected BSC testnet 97`);
const blockNumber = await publicClient.getBlockNumber();
console.log(`Chain 97 confirmed, block ${blockNumber}, contract ${LAYERLINE}, treaty 1, claim 1`);
console.log(`Roles (public addresses): cedent=${accounts.cedent.address} reinsurerA=${accounts.reinsurerA.address} reinsurerB=${accounts.reinsurerB.address} reinsurerC=${accounts.reinsurerC.address} auditor=${accounts.auditor.address} stranger(ephemeral)=${stranger.address}`);

const abi = parseAbi([
  'function treatyParties(uint256 treatyId) view returns (address cedent, address adjuster, address auditor, uint8 status)',
  'function treatyTerms(uint256 treatyId) view returns (bytes32 retention, bytes32 layerLimit, bytes32 aggregateLimit, bytes32 remainingAggregateLimit, bytes32 reinstatementPremiumBps, bytes32 totalCollateral, bytes32 totalRecoveries, bytes32 premiumOwed)',
  'function positionOf(uint256 treatyId, address reinsurer) view returns (bool invited, bool shareSubmitted, bool collateralSubmitted, bytes32 shareBps, bytes32 collateral, bytes32 paidLosses, bytes32 premiumReceivable)',
  'function claimOf(uint256 treatyId, uint256 claimId) view returns (bool settled, bytes32 documentHash, bytes32 claimAmount, bytes32 intendedRecovery, bytes32 actualRecovery, bytes32 recovery, bytes32 reinstatementPremium, bytes32 settledBit)',
  'function claimPaymentOf(uint256 treatyId, address reinsurer, uint256 claimId) view returns (bytes32)',
  'function solvencyBit(uint256 treatyId) view returns (bytes32)',
  'function placementBit(uint256 treatyId) view returns (bytes32)',
]);
const read = (functionName, args) =>
  publicClient.readContract({ address: LAYERLINE, abi, functionName, args });

const parties = await read('treatyParties', [TREATY_ID]);
console.log(`treatyParties: cedent=${parties[0]} adjuster=${parties[1]} auditor=${parties[2]} status=${parties[3]} (2=Placed)`);
if (Number(parties[3]) !== 2) throw new Error('treaty 1 is not Placed');

const terms = await read('treatyTerms', [TREATY_ID]);
const claim = await read('claimOf', [TREATY_ID, CLAIM_ID]);
console.log(`claimOf: settled=${claim[0]} documentHash=${claim[1]}`);
const positions = {};
const payments = {};
for (const label of ['reinsurerA', 'reinsurerB', 'reinsurerC']) {
  positions[label] = await read('positionOf', [TREATY_ID, accounts[label].address]);
  payments[label] = await read('claimPaymentOf', [TREATY_ID, accounts[label].address, CLAIM_ID]);
}
const solvencyHandle = await read('solvencyBit', [TREATY_ID]);
const placementHandle = await read('placementBit', [TREATY_ID]);

if (!hasFhevmRuntimeConfig()) setFhevmRuntimeConfig({ singleThread: true });
const sepoliaPublicClient = createPublicClient({
  chain: sepoliaChain,
  transport: http(env.SEPOLIA_RPC_URL?.trim() || 'https://ethereum-sepolia-rpc.publicnode.com'),
});
// Fresh client per relayer attempt (seed-script lesson: a timed-out client
// can be left in a terminated async state). BSC testnet has no
// KMSGeneration contract, so key/CRS verification reads Sepolia; all
// Layerline state and permits are chain 97.
const createFhevm = () =>
  createFhevmClient({
    publicClient,
    chain: fhevmBscTestnet,
    options: { keyVerification: { chain: fhevmSepolia, client: sepoliaPublicClient } },
  });

const relayerOptions = {
  timeout: Number(env.LAYERLINE_DECRYPT_RELAYER_TIMEOUT_MS || 600_000),
  fetchRetries: 2,
  fetchRetryDelayInMilliseconds: 10_000,
  onProgress: (p) =>
    console.log(`  relayer ${p.operation}: ${p.type}${p.jobId ? ` job ${p.jobId}` : ''}${typeof p.retryAfterMs === 'number' ? ` retryAfterMs=${p.retryAfterMs}` : ''}`),
};

async function permitFor(account) {
  const client = createFhevm();
  const transportKeyPair = await client.generateTransportKeyPair();
  // The SDK calls signer.signTypedData({ account: <address>, ... }). With a
  // plain viem wallet client that makes viem ask the RPC node to sign
  // (eth_signTypedData_v4, unavailable on public BSC testnet RPCs) instead
  // of signing locally. In the browser that address form is correct (the
  // injected wallet signs); in Node, wrap the local account so the permit
  // is signed locally and the key never leaves this process.
  const signer = {
    signTypedData: ({ domain, types, primaryType, message }) =>
      account.signTypedData({ domain, types, primaryType, message }),
  };
  const signedPermit = await client.signLegacyDecryptionPermit({
    contractAddresses: [LAYERLINE],
    startTimestamp: Math.floor(Date.now() / 1000) - 60,
    durationSeconds: 86_400,
    signerAddress: account.address,
    signer,
    transportKeyPair,
  });
  return { transportKeyPair, signedPermit };
}

const norm = (typed) => {
  const v = typed && typeof typed === 'object' && 'value' in typed ? typed.value : typed;
  return typeof v === 'bigint' ? v.toString() : v;
};

/** Batch user-decrypt `items` ([{label, handle, expected}]) as `account`. */
async function decryptBatch(roleLabel, account, items) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const t0 = Date.now();
      const permit = await permitFor(account);
      const clear = await createFhevm().decryptValues({
        encryptedValues: items.map((i) => i.handle),
        contractAddress: LAYERLINE,
        transportKeyPair: permit.transportKeyPair,
        signedPermit: permit.signedPermit,
        options: relayerOptions,
      });
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      let allOk = true;
      items.forEach((item, idx) => {
        const value = norm(clear[idx]);
        const ok = String(value) === String(item.expected);
        allOk &&= ok;
        console.log(`DECRYPT ${ok ? 'OK ' : 'MISMATCH'} ${roleLabel} ${item.label} handle=${item.handle} value=${value} expected=${item.expected}`);
      });
      console.log(`  (${roleLabel} batch of ${items.length} in ${secs}s, attempt ${attempt})`);
      if (!allOk) throw new Error(`${roleLabel} decrypted values do not match public demo terms`);
      return clear;
    } catch (err) {
      lastError = err;
      console.log(`  ${roleLabel} attempt ${attempt}/3 failed: ${scrub(err)}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 15_000));
    }
  }
  throw lastError;
}

/** A decrypt that MUST be denied. Success here fails the proof. */
async function expectDenial(label, account, handle) {
  const t0 = Date.now();
  try {
    const permit = await permitFor(account);
    const clear = await createFhevm().decryptValue({
      encryptedValue: handle,
      contractAddress: LAYERLINE,
      transportKeyPair: permit.transportKeyPair,
      signedPermit: permit.signedPermit,
      options: relayerOptions,
    });
    console.log(`DENIAL FAILED ${label} handle=${handle} unexpectedly decrypted to ${norm(clear)}`);
    return false;
  } catch (err) {
    console.log(`DENIAL OK ${label} handle=${handle} denied in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${scrub(err)}`);
    return true;
  }
}

const termLabels = ['retention', 'layerLimit', 'aggregateLimit', 'remainingAggregateLimit', 'reinstatementPremiumBps', 'totalCollateral', 'totalRecoveries', 'premiumOwed'];
const termExpected = [250n * D, 1_000n * D, 1_500n * D, 900n * D, 1_000n, 900n * D, 600n * D, 60n * D];
await decryptBatch('cedent', accounts.cedent, [
  ...termLabels.map((label, i) => ({ label: `treatyTerms.${label}`, handle: terms[i], expected: termExpected[i] })),
  { label: 'claim.claimAmount', handle: claim[2], expected: 850n * D },
  { label: 'claim.intendedRecovery', handle: claim[3], expected: 600n * D },
  { label: 'claim.actualRecovery', handle: claim[4], expected: 600n * D },
  { label: 'claim.recovery', handle: claim[5], expected: 600n * D },
  { label: 'claim.reinstatementPremium', handle: claim[6], expected: 60n * D },
]);

const positionExpected = {
  reinsurerA: { shareBps: 5_000n, collateral: 450n * D, paidLosses: 300n * D, premiumReceivable: 30n * D, payment: 300n * D },
  reinsurerB: { shareBps: 3_000n, collateral: 270n * D, paidLosses: 180n * D, premiumReceivable: 18n * D, payment: 180n * D },
  reinsurerC: { shareBps: 2_000n, collateral: 180n * D, paidLosses: 120n * D, premiumReceivable: 12n * D, payment: 120n * D },
};
for (const label of ['reinsurerA', 'reinsurerB', 'reinsurerC']) {
  const p = positions[label];
  const e = positionExpected[label];
  await decryptBatch(label, accounts[label], [
    { label: 'position.shareBps', handle: p[3], expected: e.shareBps },
    { label: 'position.collateral', handle: p[4], expected: e.collateral },
    { label: 'position.paidLosses', handle: p[5], expected: e.paidLosses },
    { label: 'position.premiumReceivable', handle: p[6], expected: e.premiumReceivable },
    { label: 'claimPaymentOf(claim1)', handle: payments[label], expected: e.payment },
  ]);
}

await decryptBatch('auditor', accounts.auditor, [
  { label: 'solvencyBit', handle: solvencyHandle, expected: true },
]);

// Public bit sanity (no permit): placement was publicly decryptable.
try {
  const placed = await createFhevm().decryptPublicValue({
    encryptedValue: placementHandle,
    options: relayerOptions,
  });
  console.log(`PUBLIC placementBit handle=${placementHandle} value=${norm(placed)} expected=true`);
} catch (err) {
  console.log(`PUBLIC placementBit decrypt failed (non-fatal, already finalised on-chain): ${scrub(err)}`);
}

const denials = [];
denials.push(await expectDenial('reinsurerA -> reinsurerB shareBps (competing reinsurer)', accounts.reinsurerA, positions.reinsurerB[3]));
denials.push(await expectDenial('reinsurerA -> reinsurerB collateral (competing reinsurer)', accounts.reinsurerA, positions.reinsurerB[4]));
denials.push(await expectDenial('stranger -> cedent retention', stranger, terms[0]));
denials.push(await expectDenial('cedent -> reinsurerB shareBps (cedent has no share right)', accounts.cedent, positions.reinsurerB[3]));

if (!denials.every(Boolean)) {
  console.log('RESULT: FAIL - at least one unauthorised decrypt succeeded');
  process.exit(1);
}
console.log('RESULT: PASS - authorised cedent/reinsurer/auditor decryption matches public demo terms; all unauthorised attempts denied. No transaction sent.');
