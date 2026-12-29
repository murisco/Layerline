import { network } from 'hardhat';
import { getAddress } from 'viem';
import {
  BSC_TESTNET_CHAIN_ID,
  CUSDC_MOCK_ADDRESS,
  DEPLOYMENT_RECORD_PATH,
  readDeploymentRecord,
  upsertTransaction,
  writeDeploymentRecord,
  type Address,
} from './lib/deployment-record.js';

/**
 * Deploy Layerline to BSC testnet (chain 97 only) and record the public
 * deployment details in docs/deployment-bsc-testnet.json.
 * Never use a mainnet key: BSC_TESTNET_PRIVATE_KEY must be a disposable,
 * faucet-funded testnet wallet.
 */
async function main() {
  const { viem } = await network.create('bscTestnet');
  const publicClient = await viem.getPublicClient();
  const chainId = await publicClient.getChainId();
  if (chainId !== BSC_TESTNET_CHAIN_ID) {
    throw new Error(
      `Refusing to deploy: expected BSC testnet chain 97, got ${chainId}. No transaction was sent.`,
    );
  }

  const [deployer] = await viem.getWalletClients();
  if (!deployer) {
    throw new Error(
      'Set BSC_TESTNET_PRIVATE_KEY for a disposable, faucet-funded testnet wallet',
    );
  }

  const token = getAddress(
    process.env.LAYERLINE_CONFIDENTIAL_TOKEN?.trim() || CUSDC_MOCK_ADDRESS,
  ) as Address;
  const tokenCode = await publicClient.getCode({ address: token });
  if (!tokenCode || tokenCode === '0x') {
    throw new Error(`No confidential token contract at ${token} on BSC testnet`);
  }

  const { contract: layerline, deploymentTransaction } =
    await viem.sendDeploymentTransaction('Layerline', [token], {
      client: { public: publicClient, wallet: deployer },
    });

  // Record the address and hash immediately, before waiting for the receipt,
  // so they are not lost if this process is interrupted.
  const record = readDeploymentRecord();
  record.status = 'deployed-unconfirmed';
  record.confidentialToken = token;
  record.layerline = getAddress(layerline.address) as Address;
  record.deployTxHash = deploymentTransaction.hash;
  record.deployer = getAddress(deployer.account.address) as Address;
  record.treatyId = null;
  record.placement = { placed: null, finalised: false };
  record.claims = [];
  record.lastError = null;
  upsertTransaction(record, {
    step: 'deployLayerline',
    actor: 'cedent',
    hash: deploymentTransaction.hash,
    blockNumber: null,
    status: 'success',
  });
  writeDeploymentRecord(record);
  console.log(`Deployment sent: ${deploymentTransaction.hash}`);
  console.log(`Layerline address: ${layerline.address}`);

  const receipt = await publicClient.waitForTransactionReceipt({
    hash: deploymentTransaction.hash,
    timeout: 240_000,
  });
  if (receipt.status !== 'success') {
    throw new Error(`Deployment transaction ${deploymentTransaction.hash} reverted on-chain`);
  }
  const code = await publicClient.getCode({ address: layerline.address });
  if (!code || code === '0x') {
    throw new Error(`No contract code at deployed address ${layerline.address}`);
  }

  record.status = 'deployed';
  upsertTransaction(record, {
    step: 'deployLayerline',
    actor: 'cedent',
    hash: deploymentTransaction.hash,
    blockNumber: receipt.blockNumber.toString(),
    status: 'success',
  });
  writeDeploymentRecord(record);

  console.log(
    JSON.stringify(
      {
        network: 'bscTestnet',
        chainId,
        deployer: deployer.account.address,
        confidentialToken: token,
        layerline: layerline.address,
        deployTxHash: deploymentTransaction.hash,
        recordPath: DEPLOYMENT_RECORD_PATH,
        nextStep: 'npm run seed:bsc-testnet',
      },
      null,
      2,
    ),
  );
}

await main();
