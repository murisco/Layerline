import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Public deployment record for Layerline on BSC testnet.
 *
 * This file is meant to be shared with judges, so it must never contain a
 * private key, mnemonic or any other secret. `writeDeploymentRecord`
 * refuses records with secret-looking field names, and error messages are
 * scrubbed of long hex strings before they are stored.
 */

export const BSC_TESTNET_CHAIN_ID = 97;
export const DEFAULT_BSC_TESTNET_RPC_URL =
  'https://data-seed-prebsc-1-s1.bnbchain.org:8545';
/** Zama ERC-7984 confidential USDC mock on BSC testnet (6 decimals, rate 1). */
export const CUSDC_MOCK_ADDRESS =
  '0xbD875FBC6048461f703691793049Da082CeF9e78' as const;
/** Public mintable ERC-20 wrapped by cUSDCMock on BSC testnet. */
export const USDC_MOCK_ADDRESS =
  '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC' as const;

export type Address = `0x${string}`;

export interface RecordedTransaction {
  /** Unique step name, for example `submitShare:reinsurerA`. */
  step: string;
  /** Role label that sent the transaction, for example `cedent`. */
  actor: string;
  /** Transaction hash, or null when the step was already done on-chain. */
  hash: string | null;
  blockNumber: string | null;
  status: 'success' | 'already-on-chain';
}

export interface DeploymentRecord {
  schemaVersion: 1;
  network: 'bscTestnet';
  chainId: 97;
  status:
    | 'not-deployed'
    | 'deployed-unconfirmed'
    | 'deployed'
    | 'seeding'
    | 'placed'
    | 'seeded';
  confidentialToken: Address;
  underlyingToken: Address;
  layerline: Address | null;
  deployTxHash: string | null;
  deployer: Address | null;
  treatyId: string | null;
  parties: {
    cedent: Address | null;
    adjuster: Address | null;
    auditor: Address | null;
    reinsurers: Array<{
      label: string;
      address: Address;
      shareBps: number;
      collateralBaseUnits: string;
    }>;
  };
  demoTerms: Record<string, unknown> | null;
  placement: { placed: boolean | null; finalised: boolean };
  claims: Array<Record<string, unknown>>;
  transactions: RecordedTransaction[];
  lastError: { step: string; message: string; at: string } | null;
  notes: string[];
  createdAt: string;
  updatedAt: string;
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEPLOYMENT_RECORD_PATH = resolve(
  repoRoot,
  'docs',
  'deployment-bsc-testnet.json',
);
/** Git-ignored local file holding generated demo wallet keys. Never share it. */
export const SEED_WALLETS_PATH = resolve(repoRoot, '.layerline-seed-wallets.json');

export function emptyDeploymentRecord(): DeploymentRecord {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    network: 'bscTestnet',
    chainId: BSC_TESTNET_CHAIN_ID,
    status: 'not-deployed',
    confidentialToken: CUSDC_MOCK_ADDRESS,
    underlyingToken: USDC_MOCK_ADDRESS,
    layerline: null,
    deployTxHash: null,
    deployer: null,
    treatyId: null,
    parties: { cedent: null, adjuster: null, auditor: null, reinsurers: [] },
    demoTerms: null,
    placement: { placed: null, finalised: false },
    claims: [],
    transactions: [],
    lastError: null,
    notes: [
      'BSC testnet only (chain 97). No mainnet deployment and no real funds.',
      'This record contains public addresses and transaction hashes only. It must never contain private keys.',
    ],
    createdAt: now,
    updatedAt: now,
  };
}

export function readDeploymentRecord(): DeploymentRecord {
  if (!existsSync(DEPLOYMENT_RECORD_PATH)) return emptyDeploymentRecord();
  const parsed = JSON.parse(
    readFileSync(DEPLOYMENT_RECORD_PATH, 'utf8'),
  ) as DeploymentRecord;
  if (parsed.chainId !== BSC_TESTNET_CHAIN_ID) {
    throw new Error(
      `Refusing to use ${DEPLOYMENT_RECORD_PATH}: expected chainId 97, got ${String(parsed.chainId)}`,
    );
  }
  // Fill any fields added after an older record was written.
  return { ...emptyDeploymentRecord(), ...parsed };
}

const SECRET_FIELD = /private|secret|mnemonic|seedphrase|seed_phrase/i;

function assertNoSecrets(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSecrets(item, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (SECRET_FIELD.test(key)) {
        throw new Error(
          `Refusing to write deployment record: field "${path}.${key}" looks like a secret`,
        );
      }
      assertNoSecrets(child, `${path}.${key}`);
    }
  }
}

/** Remove long hex strings (keys, proofs, calldata) from stored messages. */
export function scrubMessage(message: string): string {
  return message.replace(/0x[0-9a-fA-F]{43,}/g, '0x<redacted>').slice(0, 500);
}

export function writeDeploymentRecord(record: DeploymentRecord): void {
  assertNoSecrets(record, 'record');
  record.updatedAt = new Date().toISOString();
  mkdirSync(dirname(DEPLOYMENT_RECORD_PATH), { recursive: true });
  const tmp = `${DEPLOYMENT_RECORD_PATH}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  renameSync(tmp, DEPLOYMENT_RECORD_PATH);
}

/** Insert or replace the entry for a step, keeping one entry per step. */
export function upsertTransaction(
  record: DeploymentRecord,
  tx: RecordedTransaction,
): void {
  const index = record.transactions.findIndex((entry) => entry.step === tx.step);
  if (index >= 0) record.transactions[index] = tx;
  else record.transactions.push(tx);
}

export function hasRecordedStep(record: DeploymentRecord, step: string): boolean {
  return record.transactions.some((entry) => entry.step === step);
}
