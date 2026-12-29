/**
 * Seed a demo Layerline treaty on BSC testnet (chain 97 only).
 *
 * Run after `npm run deploy:bsc-testnet`:
 *
 *   npm run seed:bsc-testnet
 *
 * What it does, in order:
 *   1. Refuses any chain other than 97 and checks the confidential token is
 *      Zama's cUSDCMock wrapping the public-mint USDCMock (rate 1, 6 decimals).
 *   2. Resolves five demo roles: cedent (BSC_TESTNET_PRIVATE_KEY), three
 *      reinsurers, adjuster and auditor. Role keys come from the environment,
 *      or are generated once and saved to the git-ignored
 *      `.layerline-seed-wallets.json` when LAYERLINE_SEED_GENERATE_WALLETS=1.
 *   3. Tops up signer wallets with testnet BNB from the cedent if needed.
 *   4. Creates a treaty with encrypted terms using the Zama SDK BSC testnet
 *      preset, then each reinsurer mints USDCMock, wraps it into cUSDCMock,
 *      sets Layerline as operator, and submits an encrypted share and
 *      encrypted collateral.
 *   5. Submits placement, publicly decrypts only the placed bit through the
 *      Zama relayer, and finalises placement with the KMS proof on-chain.
 *   6. Settles demo claim(s) in phases: calculate, settle each share,
 *      finalise, record each reinstatement-premium share.
 *   7. Records public addresses and transaction hashes in
 *      docs/deployment-bsc-testnet.json after every transaction. No private
 *      key is ever written there or printed.
 *
 * The script is resumable: re-running it reads the record plus on-chain state
 * and skips steps that are already done. Set LAYERLINE_SEED_DRY_RUN=1 for a
 * read-only preflight that sends no transaction and writes no file.
 *
 * Demo terms are public constants below so judges can verify decryption.
 * A real treaty would keep these inputs private. Amounts are cUSDCMock
 * base units (6 decimals), shown here in whole dollars.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Agent, ProxyAgent, setGlobalDispatcher } from 'undici';
import { network } from 'hardhat';
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  getAddress,
  getContract,
  http,
  isAddress,
  keccak256,
  parseAbi,
  parseEther,
  parseEventLogs,
  stringToBytes,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { bscTestnet as bscTestnetChain, sepolia as sepoliaChain } from 'viem/chains';
import {
  bscTestnet as fhevmBscTestnet,
  sepolia as fhevmSepolia,
} from '@fhevm/sdk/chains';
import {
  createFhevmClient,
  hasFhevmRuntimeConfig,
  setFhevmRuntimeConfig,
} from '@fhevm/sdk/viem';
import {
  BSC_TESTNET_CHAIN_ID,
  CUSDC_MOCK_ADDRESS,
  DEFAULT_BSC_TESTNET_RPC_URL,
  DEPLOYMENT_RECORD_PATH,
  SEED_WALLETS_PATH,
  USDC_MOCK_ADDRESS,
  hasRecordedStep,
  readDeploymentRecord,
  scrubMessage,
  upsertTransaction,
  writeDeploymentRecord,
  type Address,
  type DeploymentRecord,
} from './lib/deployment-record.js';

// ---------------------------------------------------------------------------
// Demo treaty terms (public on purpose; see header comment)
// ---------------------------------------------------------------------------
const DOLLAR = 1_000_000n; // cUSDCMock has 6 decimals, wrap rate is 1.
const RETENTION = 250n * DOLLAR;
const LAYER_LIMIT = 1_000n * DOLLAR;
const AGGREGATE_LIMIT = 1_500n * DOLLAR;
const REINSTATEMENT_PREMIUM_BPS = 1_000; // 10% of each recovery.
const REINSURER_LABELS = ['reinsurerA', 'reinsurerB', 'reinsurerC'] as const;
const SHARES_BPS = [5_000, 3_000, 2_000]; // Sums to 10,000 bps.
const COLLATERAL = [750n * DOLLAR, 450n * DOLLAR, 300n * DOLLAR]; // Total = aggregate limit, so the solvency bit stays true.
const WRAP_AMOUNT = 2_000n * DOLLAR; // Same round amount for every reinsurer, so the public wrap does not reveal collateral.
const DEMO_CLAIMS = [
  { claimId: 1n, label: 'layerline-demo-claim-1', amount: 850n * DOLLAR, expectedRecovery: 600n * DOLLAR },
  { claimId: 2n, label: 'layerline-demo-claim-2', amount: 2_000n * DOLLAR, expectedRecovery: 900n * DOLLAR },
];
const ZERO_HANDLE = `0x${'0'.repeat(64)}`;
const ZERO_HASH = ZERO_HANDLE;

const usdcAbi = parseAbi([
  'function decimals() view returns (uint8)',
  'function balanceOf(address account) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
]);
const cusdcAbi = parseAbi([
  'function decimals() view returns (uint8)',
  'function underlying() view returns (address)',
  'function rate() view returns (uint256)',
  'function isOperator(address holder, address spender) view returns (bool)',
  'function setOperator(address operator, uint48 until)',
  'function wrap(address to, uint256 amount) returns (bytes32)',
]);

// ---------------------------------------------------------------------------
// Environment helpers (values are never printed)
// ---------------------------------------------------------------------------
function envFlag(name: string): boolean {
  return ['1', 'true', 'yes'].includes((process.env[name] ?? '').trim().toLowerCase());
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function envEther(name: string, fallback: string): bigint {
  const raw = process.env[name]?.trim() || fallback;
  try {
    return parseEther(raw);
  } catch {
    throw new Error(`${name} must be a BNB amount such as 0.05`);
  }
}

function privateKeyFromEnv(name: string): `0x${string}` | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  const normalised = raw.startsWith('0x') ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalised)) {
    throw new Error(`${name} is set but is not a 32-byte private key`);
  }
  return normalised as `0x${string}`;
}

function addressFromEnv(name: string): Address | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  if (!isAddress(raw)) throw new Error(`${name} is set but is not an address`);
  return getAddress(raw);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------
type RoleLabel = 'cedent' | 'reinsurerA' | 'reinsurerB' | 'reinsurerC' | 'adjuster' | 'auditor';

interface Role {
  label: RoleLabel;
  address: Address | null;
  // Wallet client for signers; null for the auditor and unresolved roles.
  wallet: any | null;
  source: string;
}

interface GeneratedWalletsFile {
  chainId: number;
  warning: string;
  createdAt: string;
  wallets: Partial<Record<RoleLabel, { address: Address; privateKey: string }>>;
}

function readGeneratedWallets(): GeneratedWalletsFile | null {
  if (!existsSync(SEED_WALLETS_PATH)) return null;
  const parsed = JSON.parse(readFileSync(SEED_WALLETS_PATH, 'utf8')) as GeneratedWalletsFile;
  if (parsed.chainId !== BSC_TESTNET_CHAIN_ID) {
    throw new Error(
      `Refusing to use ${SEED_WALLETS_PATH}: expected chainId 97. Delete it or fix it before seeding.`,
    );
  }
  return parsed;
}

function saveGeneratedWallets(file: GeneratedWalletsFile): void {
  writeFileSync(SEED_WALLETS_PATH, `${JSON.stringify(file, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  chmodSync(SEED_WALLETS_PATH, 0o600);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
// Node fetch defaults to a five-minute headers timeout. The Zama testnet
// relayer can hold an input-proof POST longer than that before returning
// headers, so allow the same one-hour window as the SDK request timeout.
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
let currentStep = 'preflight';
let record: DeploymentRecord | null = null;
const dryRun = envFlag('LAYERLINE_SEED_DRY_RUN');

async function main(): Promise<void> {
  const generateWallets = envFlag('LAYERLINE_SEED_GENERATE_WALLETS');
  const forceNewTreaty = envFlag('LAYERLINE_SEED_FORCE_NEW_TREATY');
  const claimCount = envInt('LAYERLINE_SEED_CLAIMS', 1, 0, DEMO_CLAIMS.length);
  const gasTopUpTarget = envEther('LAYERLINE_SEED_GAS_TOPUP_BNB', '0.05');
  const cedentReserve = envEther('LAYERLINE_SEED_CEDENT_RESERVE_BNB', '0.02');
  const operatorHours = envInt('LAYERLINE_SEED_OPERATOR_HOURS', 24, 1, 24 * 30);
  const rpcUrl = process.env.BSC_TESTNET_RPC_URL?.trim() || DEFAULT_BSC_TESTNET_RPC_URL;

  if (bscTestnetChain.id !== BSC_TESTNET_CHAIN_ID || fhevmBscTestnet.id !== BSC_TESTNET_CHAIN_ID) {
    throw new Error('Internal error: BSC testnet chain definitions are not chain 97');
  }

  const { viem } = await network.create('bscTestnet');
  const publicClient: any = await viem.getPublicClient();
  const chainId = await publicClient.getChainId();
  if (chainId !== BSC_TESTNET_CHAIN_ID) {
    throw new Error(
      `Refusing to seed: expected BSC testnet chain 97, RPC reported chain ${chainId}. No transaction was sent.`,
    );
  }
  console.log(`Chain check passed: BSC testnet (${chainId})${dryRun ? ' [dry run: no transactions, no files written]' : ''}`);

  const blockers: string[] = [];
  record = readDeploymentRecord();

  // --- Resolve roles -------------------------------------------------------
  const [cedentWallet] = await viem.getWalletClients();
  const roles = new Map<RoleLabel, Role>();
  roles.set('cedent', {
    label: 'cedent',
    address: cedentWallet ? getAddress(cedentWallet.account.address) : null,
    wallet: cedentWallet ?? null,
    source: cedentWallet ? 'BSC_TESTNET_PRIVATE_KEY' : 'missing',
  });
  if (!cedentWallet) {
    blockers.push('Set BSC_TESTNET_PRIVATE_KEY to a disposable, faucet-funded BSC testnet wallet (the cedent/deployer).');
  }

  const generated = readGeneratedWallets();
  const generatedToSave: GeneratedWalletsFile = generated ?? {
    chainId: BSC_TESTNET_CHAIN_ID,
    warning:
      'Disposable BSC testnet demo wallets generated by the Layerline seed script. Never use these keys on mainnet or with real funds. This file is git-ignored; do not share or commit it.',
    createdAt: new Date().toISOString(),
    wallets: {},
  };
  let generatedChanged = false;

  const roleEnvKeys: Record<Exclude<RoleLabel, 'cedent'>, string> = {
    reinsurerA: 'LAYERLINE_REINSURER_A_PRIVATE_KEY',
    reinsurerB: 'LAYERLINE_REINSURER_B_PRIVATE_KEY',
    reinsurerC: 'LAYERLINE_REINSURER_C_PRIVATE_KEY',
    adjuster: 'LAYERLINE_ADJUSTER_PRIVATE_KEY',
    auditor: 'LAYERLINE_AUDITOR_PRIVATE_KEY',
  };

  for (const label of Object.keys(roleEnvKeys) as Array<Exclude<RoleLabel, 'cedent'>>) {
    const envKey = privateKeyFromEnv(roleEnvKeys[label]);
    const saved = generated?.wallets[label];
    let privateKey: `0x${string}` | null = envKey;
    let source = envKey ? roleEnvKeys[label] : 'missing';

    if (!privateKey && saved?.privateKey) {
      if (!/^0x[0-9a-fA-F]{64}$/.test(saved.privateKey)) {
        throw new Error(`Saved generated wallet for ${label} in ${SEED_WALLETS_PATH} is not a valid private key`);
      }
      privateKey = saved.privateKey as `0x${string}`;
      source = '.layerline-seed-wallets.json';
    }

    if (!privateKey && label === 'auditor') {
      const auditorAddress = addressFromEnv('LAYERLINE_AUDITOR_ADDRESS');
      if (auditorAddress) {
        roles.set(label, { label, address: auditorAddress, wallet: null, source: 'LAYERLINE_AUDITOR_ADDRESS' });
        continue;
      }
    }

    if (!privateKey && generateWallets) {
      if (dryRun) {
        roles.set(label, { label, address: null, wallet: null, source: 'would generate on live run' });
        continue;
      }
      privateKey = generatePrivateKey();
      const account = privateKeyToAccount(privateKey);
      generatedToSave.wallets[label] = { address: account.address, privateKey };
      generatedChanged = true;
      source = 'generated and saved to .layerline-seed-wallets.json';
    }

    if (!privateKey) {
      roles.set(label, { label, address: null, wallet: null, source: 'missing' });
      blockers.push(
        label === 'auditor'
          ? 'Set LAYERLINE_AUDITOR_ADDRESS (or LAYERLINE_AUDITOR_PRIVATE_KEY), or set LAYERLINE_SEED_GENERATE_WALLETS=1.'
          : `Set ${roleEnvKeys[label]} to a disposable BSC testnet key, or set LAYERLINE_SEED_GENERATE_WALLETS=1 to generate demo wallets.`,
      );
      continue;
    }

    const account = privateKeyToAccount(privateKey);
    const wallet =
      label === 'auditor'
        ? null
        : createWalletClient({
            account,
            chain: bscTestnetChain,
            transport: http(rpcUrl),
          });
    roles.set(label, { label, address: account.address, wallet, source });
  }

  if (generatedChanged && !dryRun) {
    // Save before any transaction so generated keys survive a crash.
    saveGeneratedWallets(generatedToSave);
    console.log(`Generated demo wallet keys saved to ${SEED_WALLETS_PATH} (git-ignored, mode 0600). Never use them on mainnet.`);
  }

  const knownAddresses = [...roles.values()]
    .filter((role) => role.address)
    .map((role) => ({ label: role.label, address: role.address as Address }));
  const seen = new Map<string, RoleLabel>();
  for (const { label, address } of knownAddresses) {
    const previous = seen.get(address.toLowerCase());
    if (previous) {
      blockers.push(`Roles ${previous} and ${label} resolve to the same address ${address}; demo roles must be distinct.`);
    }
    seen.set(address.toLowerCase(), label);
  }

  // --- Resolve the deployed Layerline contract -----------------------------
  const layerlineAddress =
    addressFromEnv('LAYERLINE_ADDRESS') ??
    (record.layerline ? getAddress(record.layerline) : null);
  if (!layerlineAddress) {
    blockers.push('No Layerline deployment found. Run `npm run deploy:bsc-testnet` first, or set LAYERLINE_ADDRESS.');
  }

  let treatyId: bigint | null = null;
  let onChainStatus: number | null = null;
  const actorsNeedingGas = new Set<RoleLabel>();

  if (layerlineAddress) {
    const code = await publicClient.getCode({ address: layerlineAddress });
    if (!code || code === '0x') {
      blockers.push(`No contract code at LAYERLINE_ADDRESS ${layerlineAddress} on BSC testnet. Deploy first, then seed.`);
    } else {
      const layerlineRead: any = await viem.getContractAt('Layerline', layerlineAddress, {
        client: { public: publicClient },
      });
      const tokenOnChain = getAddress(await layerlineRead.read.token());
      if (tokenOnChain.toLowerCase() !== CUSDC_MOCK_ADDRESS.toLowerCase()) {
        blockers.push(
          `Layerline at ${layerlineAddress} is wired to token ${tokenOnChain}, not Zama cUSDCMock ${CUSDC_MOCK_ADDRESS}. Refusing to seed against an unexpected token.`,
        );
      }

      // Resume an existing treaty from the record when it belongs to this contract.
      if (!forceNewTreaty && record.treatyId && record.layerline?.toLowerCase() === layerlineAddress.toLowerCase()) {
        const candidate = BigInt(record.treatyId);
        try {
          const parties = await layerlineRead.read.treatyParties([candidate]);
          treatyId = candidate;
          onChainStatus = Number(parties[3]);
          const expected: Array<[RoleLabel, string]> = [
            ['cedent', parties[0]],
            ['adjuster', parties[1]],
            ['auditor', parties[2]],
          ];
          for (const [label, onChain] of expected) {
            const role = roles.get(label);
            if (role?.address && role.address.toLowerCase() !== onChain.toLowerCase()) {
              blockers.push(
                `Recorded treaty ${candidate} has ${label} ${onChain}, but the configured ${label} is ${role.address}. Restore the original keys or set LAYERLINE_SEED_FORCE_NEW_TREATY=1.`,
              );
            }
          }
          const reinsurersOnChain: string[] = await layerlineRead.read.reinsurersOf([candidate]);
          REINSURER_LABELS.forEach((label, index) => {
            const role = roles.get(label);
            if (role?.address && reinsurersOnChain[index] && role.address.toLowerCase() !== reinsurersOnChain[index].toLowerCase()) {
              blockers.push(
                `Recorded treaty ${candidate} has ${label} ${reinsurersOnChain[index]}, but the configured ${label} is ${role.address}. Restore the original keys or set LAYERLINE_SEED_FORCE_NEW_TREATY=1.`,
              );
            }
          });
        } catch {
          blockers.push(`Recorded treaty ${record.treatyId} could not be read from Layerline ${layerlineAddress}. Check the record before seeding.`);
        }
      }
    }
  }

  // --- Verify the confidential token pair (read-only) ----------------------
  const cusdcRead: any = getContract({ address: CUSDC_MOCK_ADDRESS, abi: cusdcAbi, client: publicClient });
  const [cusdcDecimals, underlying, rate] = await Promise.all([
    cusdcRead.read.decimals(),
    cusdcRead.read.underlying(),
    cusdcRead.read.rate(),
  ]);
  if (Number(cusdcDecimals) !== 6 || getAddress(underlying).toLowerCase() !== USDC_MOCK_ADDRESS.toLowerCase() || rate !== 1n) {
    blockers.push(
      `Unexpected cUSDCMock configuration: decimals=${String(cusdcDecimals)}, underlying=${String(underlying)}, rate=${String(rate)}. Expected 6, ${USDC_MOCK_ADDRESS}, 1.`,
    );
  } else {
    console.log(`Token check passed: cUSDCMock ${CUSDC_MOCK_ADDRESS} wraps USDCMock ${USDC_MOCK_ADDRESS} at rate 1 (6 decimals).`);
  }

  // --- Work out who still needs gas ----------------------------------------
  if (!treatyId) {
    actorsNeedingGas.add('cedent');
    REINSURER_LABELS.forEach((label) => actorsNeedingGas.add(label));
    if (claimCount > 0) actorsNeedingGas.add('adjuster');
  } else if (layerlineAddress) {
    const layerlineRead: any = await viem.getContractAt('Layerline', layerlineAddress, {
      client: { public: publicClient },
    });
    if (onChainStatus === 0 || onChainStatus === 1) actorsNeedingGas.add('cedent');
    for (const label of REINSURER_LABELS) {
      const role = roles.get(label);
      if (!role?.address) continue;
      const position = await layerlineRead.read.positionOf([treatyId, role.address]);
      if (!position[1] || !position[2]) actorsNeedingGas.add(label);
    }
    if (claimCount > 0) {
      for (const claim of DEMO_CLAIMS.slice(0, claimCount)) {
        const state = await layerlineRead.read.claimOf([treatyId, claim.claimId]);
        if (!state[0]) actorsNeedingGas.add('adjuster');
      }
    }
  }

  // --- Balance preflight -----------------------------------------------------
  const balances = new Map<RoleLabel, bigint | null>();
  for (const role of roles.values()) {
    balances.set(
      role.label,
      role.address ? await publicClient.getBalance({ address: role.address }) : null,
    );
  }
  const cedent = roles.get('cedent') as Role;
  const cedentBalance = balances.get('cedent') ?? null;
  let requiredFromCedent = cedentReserve;
  const topUps: Array<{ label: RoleLabel; address: Address; amount: bigint }> = [];
  for (const label of actorsNeedingGas) {
    if (label === 'cedent') continue;
    const role = roles.get(label) as Role;
    const balance = balances.get(label) ?? null;
    if (!role.address || balance === null) {
      // Address unknown until generation; budget a full top-up.
      requiredFromCedent += gasTopUpTarget;
      continue;
    }
    if (balance < gasTopUpTarget) {
      const amount = gasTopUpTarget - balance;
      topUps.push({ label, address: role.address, amount });
      requiredFromCedent += amount;
    }
  }
  if (cedentBalance !== null && cedentBalance < requiredFromCedent) {
    blockers.push(
      `Cedent ${cedent.address} holds ${formatEther(cedentBalance)} tBNB but seeding needs about ${formatEther(requiredFromCedent)} tBNB ` +
        `(signer top-ups to ${formatEther(gasTopUpTarget)} tBNB each plus a ${formatEther(cedentReserve)} tBNB cedent reserve). ` +
        'Fund the cedent from a BSC testnet faucet, fund signer wallets directly, or lower LAYERLINE_SEED_GAS_TOPUP_BNB.',
    );
  }

  const plan = {
    dryRun,
    chainId,
    layerline: layerlineAddress,
    treatyId: treatyId?.toString() ?? null,
    treatyStatus: onChainStatus,
    claimsToSettle: claimCount,
    roles: [...roles.values()].map((role) => ({
      label: role.label,
      address: role.address,
      source: role.source,
      balanceTbnb: balances.get(role.label) != null ? formatEther(balances.get(role.label) as bigint) : null,
      needsGasTopUp: topUps.some((topUp) => topUp.label === role.label),
    })),
    demoTermsDollars: {
      retention: Number(RETENTION / DOLLAR),
      layerLimit: Number(LAYER_LIMIT / DOLLAR),
      aggregateLimit: Number(AGGREGATE_LIMIT / DOLLAR),
      reinstatementPremiumBps: REINSTATEMENT_PREMIUM_BPS,
      sharesBps: SHARES_BPS,
      collateral: COLLATERAL.map((amount) => Number(amount / DOLLAR)),
      wrapPerReinsurer: Number(WRAP_AMOUNT / DOLLAR),
      claims: DEMO_CLAIMS.slice(0, claimCount).map((claim) => Number(claim.amount / DOLLAR)),
    },
    blockers,
  };
  console.log(JSON.stringify(plan, null, 2));

  if (dryRun) {
    if (blockers.length > 0) {
      console.log(`Dry run result: NOT READY (${blockers.length} blocker(s) above). No transaction was sent and no file was written.`);
      process.exitCode = 2;
    } else {
      console.log('Dry run result: READY. No transaction was sent and no file was written.');
    }
    return;
  }
  if (blockers.length > 0) {
    throw new Error(`Seeding is blocked:\n- ${blockers.join('\n- ')}`);
  }
  if (!layerlineAddress || !cedent.address || !cedent.wallet) {
    throw new Error('Seeding is blocked: deployment or cedent wallet is missing.');
  }

  // --- Initialise the public record before the first transaction -----------
  record.layerline = layerlineAddress;
  record.confidentialToken = CUSDC_MOCK_ADDRESS;
  record.underlyingToken = USDC_MOCK_ADDRESS;
  record.status = 'seeding';
  record.lastError = null;
  record.parties = {
    cedent: cedent.address,
    adjuster: roles.get('adjuster')?.address ?? null,
    auditor: roles.get('auditor')?.address ?? null,
    reinsurers: REINSURER_LABELS.map((label, index) => ({
      label,
      address: roles.get(label)?.address as Address,
      shareBps: SHARES_BPS[index],
      collateralBaseUnits: COLLATERAL[index].toString(),
    })),
  };
  record.demoTerms = {
    note: 'Public demo inputs so judges can verify authorised decryption. A real treaty would keep these private.',
    unit: 'cUSDCMock base units (6 decimals)',
    retentionBaseUnits: RETENTION.toString(),
    layerLimitBaseUnits: LAYER_LIMIT.toString(),
    aggregateLimitBaseUnits: AGGREGATE_LIMIT.toString(),
    reinstatementPremiumBps: REINSTATEMENT_PREMIUM_BPS,
    wrapPerReinsurerBaseUnits: WRAP_AMOUNT.toString(),
  };
  record.claims = DEMO_CLAIMS.slice(0, claimCount).map((claim) => ({
    claimId: claim.claimId.toString(),
    documentLabel: claim.label,
    documentHash: keccak256(stringToBytes(claim.label)),
    claimAmountBaseUnits: claim.amount.toString(),
    expectedRecoveryBaseUnits: claim.expectedRecovery.toString(),
    status: 'planned',
  }));
  if (forceNewTreaty) {
    record.treatyId = null;
    record.placement = { placed: null, finalised: false };
    treatyId = null;
    onChainStatus = null;
  }
  writeDeploymentRecord(record);

  // --- Helpers for the live run ---------------------------------------------
  const layerlineByLabel = new Map<RoleLabel, any>();
  async function layerlineFor(label: RoleLabel): Promise<any> {
    const cached = layerlineByLabel.get(label);
    if (cached) return cached;
    const role = roles.get(label) as Role;
    const contract: any = await viem.getContractAt('Layerline', layerlineAddress as Address, {
      client: { public: publicClient, wallet: role.wallet },
    });
    layerlineByLabel.set(label, contract);
    return contract;
  }
  const layerlineRead: any = await viem.getContractAt('Layerline', layerlineAddress, {
    client: { public: publicClient },
  });

  async function sendTx(
    step: string,
    actor: RoleLabel,
    send: () => Promise<`0x${string}`>,
  ): Promise<any> {
    currentStep = step;
    console.log(`Sending ${step} as ${actor} ...`);
    const hash = await send();
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 240_000 });
    if (receipt.status !== 'success') {
      throw new Error(`Transaction ${step} (${hash}) reverted on-chain`);
    }
    upsertTransaction(record as DeploymentRecord, {
      step,
      actor,
      hash,
      blockNumber: receipt.blockNumber.toString(),
      status: 'success',
    });
    writeDeploymentRecord(record as DeploymentRecord);
    console.log(`Confirmed ${step}: ${hash} (block ${receipt.blockNumber})`);
    return receipt;
  }

  if (!hasFhevmRuntimeConfig()) setFhevmRuntimeConfig({ singleThread: true });
  // BSC testnet has no KMSGeneration contract, so the SDK verifies the FHE
  // public key and CRS against Sepolia (same Zama testnet gateway/relayer).
  // This is a read-only Sepolia client; all Layerline transactions remain on
  // BSC testnet chain 97.
  const sepoliaPublicClient = createPublicClient({
    chain: sepoliaChain,
    transport: http(
      process.env.SEPOLIA_RPC_URL?.trim() ||
        'https://ethereum-sepolia-rpc.publicnode.com',
    ),
  });
  // Create a fresh client for every relayer attempt. Reusing a client after
  // a relayer timeout can leave its async request state terminated, which
  // makes later retries fail immediately with a state assertion.
  const createFhevm = (): any =>
    createFhevmClient({
      publicClient,
      chain: fhevmBscTestnet,
      options: {
        keyVerification: { chain: fhevmSepolia, client: sepoliaPublicClient },
      },
    });

  // The testnet relayer can be slow to accept input-proof jobs; retry the
  // whole encryption a few times instead of failing the seed on one timeout.
  const relayerOptions = {
    // Match the high-level Zama SDK default: an input-proof job can queue
    // for a long time before the relayer returns response headers.
    timeout: envInt('LAYERLINE_SEED_RELAYER_TIMEOUT_MS', 3_600_000, 60_000, 7_200_000),
    fetchRetries: 2,
    fetchRetryDelayInMilliseconds: 10_000,
    onProgress: (progress: any) => {
      console.log(
        `  Zama relayer ${progress.operation}: ${progress.type}` +
          `${progress.jobId ? ` job ${progress.jobId}` : ''}` +
          `${typeof progress.retryAfterMs === 'number' ? ` retryAfterMs=${progress.retryAfterMs}` : ''}`,
      );
    },
  };
  async function encryptWithRetry(
    type: 'uint64' | 'uint16',
    value: bigint | number,
    user: Address,
  ): Promise<{ handle: `0x${string}`; proof: `0x${string}` }> {
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        const result = await createFhevm().encryptValue({
          value: { type, value },
          contractAddress: layerlineAddress,
          userAddress: user,
          options: relayerOptions,
        });
        return {
          handle: result.encryptedValue as `0x${string}`,
          proof: result.inputProof as `0x${string}`,
        };
      } catch (error) {
        lastError = error;
        if (attempt === 5) break;
        console.log(
          `Encryption attempt ${attempt}/5 failed (${error instanceof Error ? error.message.split('\n')[0] : 'unknown error'}); retrying in 15s ...`,
        );
        await sleep(15_000);
      }
    }
    throw lastError;
  }
  async function encrypt64(value: bigint, user: Address): Promise<{ handle: `0x${string}`; proof: `0x${string}` }> {
    return encryptWithRetry('uint64', value, user);
  }
  async function encrypt16(value: number, user: Address): Promise<{ handle: `0x${string}`; proof: `0x${string}` }> {
    return encryptWithRetry('uint16', value, user);
  }

  // --- Fund signer wallets ----------------------------------------------------
  for (const topUp of topUps) {
    await sendTx(`fundGas:${topUp.label}`, 'cedent', () =>
      cedent.wallet.sendTransaction({ to: topUp.address, value: topUp.amount }),
    );
  }

  // --- Create the treaty if needed --------------------------------------------
  if (!treatyId) {
    currentStep = 'encryptTreatyTerms';
    console.log('Encrypting treaty terms with the Zama SDK (BSC testnet) ...');
    const retention = await encrypt64(RETENTION, cedent.address);
    const layerLimit = await encrypt64(LAYER_LIMIT, cedent.address);
    const aggregateLimit = await encrypt64(AGGREGATE_LIMIT, cedent.address);
    const premiumBps = await encrypt16(REINSTATEMENT_PREMIUM_BPS, cedent.address);
    const cedentLayerline = await layerlineFor('cedent');
    const receipt = await sendTx('createTreaty', 'cedent', () =>
      cedentLayerline.write.createTreaty(
        [
          roles.get('adjuster')?.address,
          roles.get('auditor')?.address,
          REINSURER_LABELS.map((label) => roles.get(label)?.address),
          retention.handle,
          retention.proof,
          layerLimit.handle,
          layerLimit.proof,
          aggregateLimit.handle,
          aggregateLimit.proof,
          premiumBps.handle,
          premiumBps.proof,
        ],
        { account: cedent.wallet.account },
      ),
    );
    const created = parseEventLogs({
      abi: cedentLayerline.abi,
      eventName: 'TreatyCreated',
      logs: receipt.logs,
    }) as any[];
    if (created.length !== 1) throw new Error('TreatyCreated event not found in createTreaty receipt');
    treatyId = BigInt(created[0].args.treatyId);
    record.treatyId = treatyId.toString();
    // Scope the create step to the new treaty so a later forced re-seed keeps both hashes.
    upsertTransaction(record, {
      step: `createTreaty:treaty-${treatyId}`,
      actor: 'cedent',
      hash: receipt.transactionHash,
      blockNumber: receipt.blockNumber.toString(),
      status: 'success',
    });
    record.transactions = record.transactions.filter((entry) => entry.step !== 'createTreaty');
    writeDeploymentRecord(record);
    console.log(`Treaty created: id ${treatyId}`);
  } else {
    console.log(`Resuming treaty ${treatyId} (on-chain status ${onChainStatus})`);
  }
  const treatyScope = `treaty-${treatyId}`;

  // --- Reinsurer shares and collateral -----------------------------------------
  const operatorUntil = Math.floor(Date.now() / 1000) + operatorHours * 3600;
  for (let index = 0; index < REINSURER_LABELS.length; index++) {
    const label = REINSURER_LABELS[index];
    const role = roles.get(label) as Role;
    const address = role.address as Address;
    const position = await layerlineRead.read.positionOf([treatyId, address]);
    const shareSubmitted: boolean = position[1];
    const collateralSubmitted: boolean = position[2];
    if (shareSubmitted && collateralSubmitted) {
      console.log(`${label}: share and collateral already submitted, skipping.`);
      continue;
    }

    const usdc: any = getContract({
      address: USDC_MOCK_ADDRESS,
      abi: usdcAbi,
      client: { public: publicClient, wallet: role.wallet },
    });
    const cusdc: any = getContract({
      address: CUSDC_MOCK_ADDRESS,
      abi: cusdcAbi,
      client: { public: publicClient, wallet: role.wallet },
    });

    if (!collateralSubmitted) {
      const usdcBalance: bigint = await usdc.read.balanceOf([address]);
      if (usdcBalance < WRAP_AMOUNT && !hasRecordedStep(record, `wrap:${treatyScope}:${label}`)) {
        await sendTx(`mintUsdcMock:${treatyScope}:${label}`, label, () =>
          usdc.write.mint([address, WRAP_AMOUNT], { account: role.wallet.account }),
        );
      }
      const allowance: bigint = await usdc.read.allowance([address, CUSDC_MOCK_ADDRESS]);
      if (allowance < WRAP_AMOUNT && !hasRecordedStep(record, `wrap:${treatyScope}:${label}`)) {
        await sendTx(`approveWrap:${treatyScope}:${label}`, label, () =>
          usdc.write.approve([CUSDC_MOCK_ADDRESS, WRAP_AMOUNT], { account: role.wallet.account }),
        );
      }
      if (!hasRecordedStep(record, `wrap:${treatyScope}:${label}`)) {
        await sendTx(`wrap:${treatyScope}:${label}`, label, () =>
          cusdc.write.wrap([address, WRAP_AMOUNT], { account: role.wallet.account }),
        );
      }
      const isOperator: boolean = await cusdc.read.isOperator([address, layerlineAddress]);
      if (!isOperator) {
        console.log(
          `${label}: setting Layerline as ERC-7984 operator for ${operatorHours}h. ` +
            'Operator approval is time-limited but unlimited in amount; this is a disposable testnet wallet.',
        );
        await sendTx(`setOperator:${treatyScope}:${label}`, label, () =>
          cusdc.write.setOperator([layerlineAddress, operatorUntil], { account: role.wallet.account }),
        );
      }
    }

    const layerline = await layerlineFor(label);
    if (!shareSubmitted) {
      currentStep = `encryptShare:${label}`;
      const share = await encrypt16(SHARES_BPS[index], address);
      await sendTx(`submitShare:${treatyScope}:${label}`, label, () =>
        layerline.write.submitShare([treatyId, share.handle, share.proof], { account: role.wallet.account }),
      );
    }
    if (!collateralSubmitted) {
      currentStep = `encryptCollateral:${label}`;
      const collateral = await encrypt64(COLLATERAL[index], address);
      await sendTx(`submitCollateral:${treatyScope}:${label}`, label, () =>
        layerline.write.submitCollateral([treatyId, collateral.handle, collateral.proof], {
          account: role.wallet.account,
        }),
      );
    }
  }

  // --- Placement ----------------------------------------------------------------
  let parties = await layerlineRead.read.treatyParties([treatyId]);
  let status = Number(parties[3]);
  if (status === 0) {
    const cedentLayerline = await layerlineFor('cedent');
    await sendTx(`submitPlacement:${treatyScope}`, 'cedent', () =>
      cedentLayerline.write.submitPlacement([treatyId], { account: cedent.wallet.account }),
    );
    status = 1;
  }
  if (status === 1) {
    currentStep = 'decryptPlacementBit';
    const placementHandle: string = await layerlineRead.read.placementBit([treatyId]);
    const attempts = envInt('LAYERLINE_SEED_DECRYPT_ATTEMPTS', 30, 1, 120);
    const delaySeconds = envInt('LAYERLINE_SEED_DECRYPT_DELAY_SECONDS', 10, 1, 120);
    let decryption: any = null;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        console.log(`Publicly decrypting the placed bit via the Zama relayer (attempt ${attempt}/${attempts}) ...`);
        decryption = await createFhevm().decryptPublicValuesWithSignatures({
          encryptedValues: [placementHandle],
          options: relayerOptions,
        });
        break;
      } catch (error) {
        if (attempt === attempts) throw error;
        console.log(`Relayer not ready yet; waiting ${delaySeconds}s ...`);
        await sleep(delaySeconds * 1000);
      }
    }
    const placed = decryption?.clearValues?.[0]?.value;
    if (typeof placed !== 'boolean') {
      throw new Error('Zama relayer did not return a boolean placed bit');
    }
    record.placement = { placed, finalised: false };
    writeDeploymentRecord(record);
    const cedentLayerline = await layerlineFor('cedent');
    await sendTx(`finalisePlacement:${treatyScope}`, 'cedent', () =>
      cedentLayerline.write.finalisePlacement(
        [
          treatyId,
          placed,
          decryption.checkSignaturesArgs.abiEncodedCleartexts,
          decryption.checkSignaturesArgs.decryptionProof,
        ],
        { account: cedent.wallet.account },
      ),
    );
    record.placement = { placed, finalised: true };
    writeDeploymentRecord(record);
    if (!placed) {
      throw new Error(
        'Placement finalised as NOT placed: encrypted shares or collateral did not meet the treaty terms. ' +
          'The treaty cannot be repaired in place because shares/collateral are already submitted; ' +
          'investigate, then re-run with LAYERLINE_SEED_FORCE_NEW_TREATY=1.',
      );
    }
    status = 2;
  }
  if (status !== 2) {
    throw new Error(`Treaty ${treatyId} is in unexpected status ${status}; expected Placed (2).`);
  }
  record.status = claimCount > 0 ? 'seeding' : 'placed';
  writeDeploymentRecord(record);
  console.log(`Treaty ${treatyId} is placed.`);

  // --- Demo claims ----------------------------------------------------------------
  const adjuster = roles.get('adjuster') as Role;
  const adjusterLayerline = claimCount > 0 ? await layerlineFor('adjuster') : null;
  for (const claim of DEMO_CLAIMS.slice(0, claimCount)) {
    const claimScope = `${treatyScope}:claim-${claim.claimId}`;
    let claimState = await layerlineRead.read.claimOf([treatyId, claim.claimId]);
    const calculated = claimState[1] !== ZERO_HASH;
    if (!calculated) {
      currentStep = `encryptClaim:${claim.claimId}`;
      const encryptedClaim = await encrypt64(claim.amount, adjuster.address as Address);
      await sendTx(`calculateClaim:${claimScope}`, 'adjuster', () =>
        adjusterLayerline.write.calculateClaim(
          [
            treatyId,
            claim.claimId,
            keccak256(stringToBytes(claim.label)),
            encryptedClaim.handle,
            encryptedClaim.proof,
          ],
          { account: adjuster.wallet.account },
        ),
      );
    }
    for (const label of REINSURER_LABELS) {
      const role = roles.get(label) as Role;
      const paymentHandle: string = await layerlineRead.read.claimPaymentOf([
        treatyId,
        role.address,
        claim.claimId,
      ]);
      if (paymentHandle === ZERO_HANDLE) {
        await sendTx(`settleClaimShare:${claimScope}:${label}`, 'adjuster', () =>
          adjusterLayerline.write.settleClaimShare([treatyId, claim.claimId, role.address], {
            account: adjuster.wallet.account,
          }),
        );
      }
    }
    claimState = await layerlineRead.read.claimOf([treatyId, claim.claimId]);
    if (!claimState[0]) {
      await sendTx(`finaliseClaim:${claimScope}`, 'adjuster', () =>
        adjusterLayerline.write.finaliseClaim([treatyId, claim.claimId], {
          account: adjuster.wallet.account,
        }),
      );
    }
    for (const label of REINSURER_LABELS) {
      const step = `recordPremiumShare:${claimScope}:${label}`;
      if (hasRecordedStep(record, step)) continue;
      const role = roles.get(label) as Role;
      try {
        await sendTx(step, 'adjuster', () =>
          adjusterLayerline.write.recordPremiumShare([treatyId, claim.claimId, role.address], {
            account: adjuster.wallet.account,
          }),
        );
      } catch (error: any) {
        const already =
          error?.cause?.data?.errorName === 'AlreadySubmitted' ||
          String(error?.message ?? '').includes('AlreadySubmitted');
        if (!already) throw error;
        upsertTransaction(record, {
          step,
          actor: 'adjuster',
          hash: null,
          blockNumber: null,
          status: 'already-on-chain',
        });
        writeDeploymentRecord(record);
      }
    }
    const recordClaim = record.claims.find(
      (entry) => entry.claimId === claim.claimId.toString(),
    );
    if (recordClaim) recordClaim.status = 'settled';
    writeDeploymentRecord(record);
    console.log(`Claim ${claim.claimId} settled.`);
  }

  // --- Final verification ------------------------------------------------------------
  currentStep = 'finalVerification';
  parties = await layerlineRead.read.treatyParties([treatyId]);
  if (Number(parties[3]) !== 2) throw new Error(`Final check failed: treaty status is ${parties[3]}, expected Placed (2)`);
  const reinsurersOnChain: string[] = await layerlineRead.read.reinsurersOf([treatyId]);
  if (reinsurersOnChain.length !== 3) throw new Error('Final check failed: expected 3 reinsurers on-chain');
  for (const claim of DEMO_CLAIMS.slice(0, claimCount)) {
    const state = await layerlineRead.read.claimOf([treatyId, claim.claimId]);
    if (!state[0]) throw new Error(`Final check failed: claim ${claim.claimId} is not settled`);
  }

  record.status = claimCount > 0 ? 'seeded' : 'placed';
  record.lastError = null;
  writeDeploymentRecord(record);
  console.log(
    JSON.stringify(
      {
        status: record.status,
        chainId: BSC_TESTNET_CHAIN_ID,
        layerline: layerlineAddress,
        treatyId: treatyId.toString(),
        parties: record.parties,
        transactionsRecorded: record.transactions.length,
        recordPath: DEPLOYMENT_RECORD_PATH,
      },
      null,
      2,
    ),
  );
}

try {
  await main();
} catch (error: any) {
  const message = scrubMessage(String(error?.shortMessage ?? error?.message ?? error));
  console.error(`Seed failed at step "${currentStep}": ${message}`);
  const failedRecord = record as DeploymentRecord | null;
  if (failedRecord && !dryRun && failedRecord.layerline) {
    try {
      failedRecord.lastError = { step: currentStep, message, at: new Date().toISOString() };
      writeDeploymentRecord(failedRecord);
      console.error(`Progress so far is recorded in ${DEPLOYMENT_RECORD_PATH}. Fix the issue and re-run; completed steps are skipped.`);
    } catch {
      // Never mask the original error with a record-writing error.
    }
  }
  process.exitCode = 1;
}
