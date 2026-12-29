/**
 * Bounded Zama testnet relayer probe. Sends no transaction, needs no key.
 *
 * Usage:
 *   node scripts/probe-relayer.mjs keyurl
 *   node scripts/probe-relayer.mjs badpost
 *   node scripts/probe-relayer.mjs encrypt-bsc [timeoutMs]
 *   node scripts/probe-relayer.mjs encrypt-sepolia [timeoutMs]
 *
 * Set PROBE_NO_PROXY=1 to skip the HTTPS_PROXY dispatcher the seed script
 * uses, to tell a proxy problem apart from a relayer problem.
 * Encrypt modes only ask the relayer for an input proof; nothing is
 * submitted on-chain and the proof is discarded.
 */
import { readFileSync } from 'node:fs';
import { Agent, ProxyAgent, setGlobalDispatcher } from 'undici';
import { createPublicClient, http } from 'viem';
import { bscTestnet as bscChain, sepolia as sepoliaChain } from 'viem/chains';
import { bscTestnet, sepolia } from '@fhevm/sdk/chains';
import {
  createFhevmClient,
  hasFhevmRuntimeConfig,
  setFhevmRuntimeConfig,
} from '@fhevm/sdk/viem';

const mode = process.argv[2] ?? 'keyurl';
const timeoutMs = Number(process.argv[3] ?? 120_000);
const relayerUrl = bscTestnet.fhevm.relayerUrl;
const started = Date.now();
const elapsed = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;

const proxyUrl = process.env.HTTPS_PROXY || process.env.https_proxy;
const useProxy = Boolean(proxyUrl) && process.env.PROBE_NO_PROXY !== '1';
setGlobalDispatcher(
  useProxy
    ? new ProxyAgent({
        uri: proxyUrl,
        headersTimeout: timeoutMs + 30_000,
        bodyTimeout: timeoutMs + 30_000,
        connectTimeout: 30_000,
      })
    : new Agent({
        headersTimeout: timeoutMs + 30_000,
        bodyTimeout: timeoutMs + 30_000,
        connectTimeout: 30_000,
      }),
);
console.log(
  `mode=${mode} timeoutMs=${timeoutMs} proxy=${useProxy ? 'yes (HTTPS_PROXY)' : 'no'} relayer=${relayerUrl}`,
);
console.log(
  `preset bscTestnet id=${bscTestnet.id} gateway=${bscTestnet.fhevm.gateway.id} acl=${bscTestnet.fhevm.contracts.acl.address} inputVerifier=${bscTestnet.fhevm.contracts.inputVerifier.address} kmsVerifier=${bscTestnet.fhevm.contracts.kmsVerifier.address}`,
);

async function timedFetch(label, url, init) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    console.log(
      `${label}: HTTP ${res.status} in ${((Date.now() - t0) / 1000).toFixed(1)}s, ${text.length} bytes: ${text.slice(0, 300)}`,
    );
    return res.status;
  } catch (error) {
    console.log(
      `${label}: FAILED after ${((Date.now() - t0) / 1000).toFixed(1)}s: ${error?.name} ${error?.cause?.code ?? ''} ${String(error?.message ?? error).slice(0, 300)}`,
    );
    return null;
  }
}

if (mode === 'keyurl') {
  await timedFetch('GET /v2/keyurl', `${relayerUrl}/v2/keyurl`, {
    headers: { 'zama-sdk-name': 'probe', 'zama-sdk-version': '0.14.10' },
  });
} else if (mode === 'badpost') {
  // Deliberately invalid payload: a healthy relayer should reject this
  // fast (400), proving the POST path itself answers.
  await timedFetch('POST /v2/input-proof (invalid payload)', `${relayerUrl}/v2/input-proof`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ciphertextWithInputVerification: '00',
      contractAddress: '0x10b28B3D4eF0938e27DC855E68B58494CF727992',
      contractChainId: '0x61',
      extraData: '0x00',
      userAddress: '0x8Bab62A169Dbebc4Fb18A1c9484145a2BC32cadE',
    }),
  });
} else if (mode === 'encrypt-bsc' || mode === 'encrypt-sepolia') {
  const record = JSON.parse(
    readFileSync(new URL('../docs/deployment-bsc-testnet.json', import.meta.url), 'utf8'),
  );
  if (!hasFhevmRuntimeConfig()) setFhevmRuntimeConfig({ singleThread: true });
  const sepoliaPublicClient = createPublicClient({
    chain: sepoliaChain,
    transport: http(
      process.env.SEPOLIA_RPC_URL?.trim() || 'https://ethereum-sepolia-rpc.publicnode.com',
    ),
  });
  const bscPublicClient = createPublicClient({
    chain: bscChain,
    transport: http(
      process.env.BSC_TESTNET_RPC_URL?.trim() ||
        'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
    ),
  });
  const isBsc = mode === 'encrypt-bsc';
  const client = createFhevmClient({
    publicClient: isBsc ? bscPublicClient : sepoliaPublicClient,
    chain: isBsc ? bscTestnet : sepolia,
    options: isBsc
      ? { keyVerification: { chain: sepolia, client: sepoliaPublicClient } }
      : undefined,
  });
  console.log(`encrypting one uint64 for chain ${isBsc ? 97 : 11155111} ...`);
  try {
    const result = await client.encryptValue({
      value: { type: 'uint64', value: 250_000_000n },
      contractAddress: record.layerline,
      userAddress: record.parties.cedent,
      options: {
        timeout: timeoutMs,
        fetchRetries: 0,
        onProgress: (p) =>
          console.log(
            `  [${elapsed()}] progress ${p.operation} ${p.type}${p.jobId ? ` job=${p.jobId}` : ''}${typeof p.retryAfterMs === 'number' ? ` retryAfterMs=${p.retryAfterMs}` : ''}`,
          ),
      },
    });
    console.log(
      `ENCRYPT OK in ${elapsed()}: handle=${String(result.encryptedValue).slice(0, 18)}... proofBytes=${(String(result.inputProof).length - 2) / 2}`,
    );
  } catch (error) {
    console.log(
      `ENCRYPT FAILED after ${elapsed()}: ${String(error?.message ?? error).slice(0, 600)}`,
    );
    process.exitCode = 1;
  }
} else {
  console.error(`Unknown mode "${mode}". Use keyurl, badpost, encrypt-bsc or encrypt-sepolia.`);
  process.exitCode = 2;
}
