/**
 * ENSv2 namespace bootstrap — the ENS-track evidence.
 *
 * Stands up a hierarchical namespace on ENSv2 (Sepolia, canonical deployment):
 *
 *   1. deploy a PermissionedResolver proxy (VerifiableFactory, CREATE2),
 *      initialized with a Grant[] of root roles
 *   2. deploy a UserRegistry proxy — the namespace's own subname registry,
 *      where each agent identity is an ERC-1155 token
 *   3. register <ns>.eth via the ETHRegistrar (commit-reveal, paid in the
 *      ENS mock USDC) with the UserRegistry as subregistry and the resolver
 *   4. issue the agent a subname (<agent>.<ns>.eth) as a transferable token
 *      carrying its own role bitmap
 *   5. write the trust records on the resolver, keyed by DNS-encoded name
 *   6. resolve them back the way a buyer agent would: walk
 *      ETHRegistry -> UserRegistry -> resolver.resolve (no indexer needed)
 *
 * IMPORTANT: this file targets the *deployed* ENSv2 contracts, whose ABI is
 * shipped in @ensdomains/ensjs (ensjs-abi/src/v2). It differs from the
 * contracts-v2 main-branch source: initializers take Grant[] tuples
 * (IEACGrantInitializable), and resolver setters take the DNS-encoded name
 * (bytes), not a bytes32 node.
 *
 * Modes:
 *   node src/ensv2.js --show             print the plan + record set (dry-run,
 *                                        no chain, no dependencies)
 *   node src/ensv2.js --setup            steps 1-3: stand up the namespace
 *   node src/ensv2.js --issue [label]    steps 4-5: issue an agent subname
 *                                        (default label: bondbot)
 *   node src/ensv2.js --resolve [name]  step 6: walk the registries and print
 *                                        the trust profile
 *
 * Live requires: npm i ethers  +  ENS_RPC (Sepolia)  +  ENS_PRIVATE_KEY
 *                (+ a little ETH for gas; the mock USDC is minted freely)
 *
 * Sepolia addresses are the canonical ENSv2 deployment
 * (docs.ens.domains/learn/deployments).
 */
const { buildRecords } = require("./ens.js");

// ---------------------------------------------------------------------------
// Canonical ENSv2 deployment on Sepolia
// ---------------------------------------------------------------------------
const ENSV2_SEPOLIA = {
  ethRegistry: "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4",
  ethRegistrar: "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3",
  universalResolver: "0x24e1d8e068620b647ca097f961a61055f4f42d72",
  permissionedResolverImpl: "0x115eb53f0c60696633855f90b138178fb40b2b2c",
  userRegistryImpl: "0x0822d199699f0a9d378617817a1439663234a126",
  verifiableFactory: "0xda70306c98e97ece36f997a21368e53298572991",
  // ENS's own test payment token for the Sepolia registrar; anyone can mint.
  mockUsdc: "0x240b0316df57887dbbe58b586508b19e633a14aa",
  // Circle's Sepolia USDC — the registrar also accepts this one.
  circleUsdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
};

// ---------------------------------------------------------------------------
// Role bitmaps (nybble-packed, Enhanced Access Control).
// Regular role at nybble N = 1 << (N*4); its admin counterpart is << 128.
// Sources: RegistryRolesLib.sol, PermissionedResolverLib.sol (contracts-v2).
// ---------------------------------------------------------------------------
const R = (n) => 1n << BigInt(4 * n);
const RA = (n) => R(n) << 128n; // admin counterpart

const REGISTRY_ROLES = {
  REGISTRAR: R(0), // root only: register new labels
  REGISTER_RESERVED: R(1),
  SET_PARENT: R(2),
  UNREGISTER: R(3),
  RENEW: R(4),
  SET_SUBREGISTRY: R(5),
  SET_RESOLVER: R(6),
  CAN_TRANSFER_ADMIN: RA(7), // token only: enables ERC-1155 transfers
  WAS_RESERVED: R(8),
  SET_URI: R(9),
  CAN_NAME: R(30),
  UPGRADE: R(31),
};

const RESOLVER_ROLES = {
  SET_ADDR: R(0),
  SET_TEXT: R(1),
  SET_CONTENTHASH: R(2),
  SET_PUBKEY: R(3),
  SET_ABI: R(4),
  SET_INTERFACE: R(5),
  SET_NAME: R(6),
  SET_ALIAS: R(7),
  CLEAR: R(8),
  SET_DATA: R(9),
  CAN_NAME: R(30),
  UPGRADE: R(31),
};

// Root roles we take on the UserRegistry: register + renew + unregister,
// each with its admin counterpart so roles can be delegated later.
const NAMESPACE_ROOT_ROLES =
  REGISTRY_ROLES.REGISTRAR | RA(0) |
  REGISTRY_ROLES.RENEW | RA(4) |
  REGISTRY_ROLES.UNREGISTER | RA(3) |
  REGISTRY_ROLES.UPGRADE | RA(31);

// Roles the agent's subname token carries: it may re-point its resolver and
// child registry, renew itself, unregister itself, and — notably — be
// transferred (identity is a tradeable, ERC-1155 asset).
const AGENT_TOKEN_ROLES =
  REGISTRY_ROLES.SET_SUBREGISTRY | RA(5) |
  REGISTRY_ROLES.SET_RESOLVER | RA(6) |
  REGISTRY_ROLES.CAN_TRANSFER_ADMIN |
  REGISTRY_ROLES.RENEW | RA(4) |
  REGISTRY_ROLES.UNREGISTER | RA(3);

// Root roles we take on the resolver: set text + address records, clear
// records, upgrade. Root-resource grants apply to every name (EAC fallback).
const RESOLVER_ROOT_ROLES =
  RESOLVER_ROLES.SET_TEXT | RA(1) |
  RESOLVER_ROLES.SET_ADDR | RA(0) |
  RESOLVER_ROLES.CLEAR | RA(8) |
  RESOLVER_ROLES.UPGRADE | RA(31);

// ---------------------------------------------------------------------------
// DNS wire-format encoding (ENSIP-10 / ENSIP-15 labels) — zero dependencies.
// The deployed resolver's setters and resolve() key records by the
// DNS-encoded name, not by a bytes32 node.
// ---------------------------------------------------------------------------
function dnsEncode(name) {
  const out = [];
  for (const label of name.replace(/\.eth$/, "").split(".").concat(["eth"])) {
    if (!label) throw new Error("empty label in " + name);
    out.push(Buffer.from([label.length]), label);
  }
  out.push(Buffer.from([0]));
  return "0x" + Buffer.concat(out.map((b) => Buffer.isBuffer(b) ? b : Buffer.from(b, "utf8"))).toString("hex");
}

// ---------------------------------------------------------------------------
// Plan (pure data — safe for the zero-dependency demo)
// ---------------------------------------------------------------------------
const ONE_YEAR = 31536000n;

function plan({ namespace = "bondagent", agent = "bondbot", paymentToken = ENSV2_SEPOLIA.mockUsdc, duration = ONE_YEAR } = {}) {
  return {
    chain: "sepolia",
    namespace: `${namespace}.eth`,
    agentName: `${agent}.${namespace}.eth`,
    contracts: ENSV2_SEPOLIA,
    steps: [
      "1. deployProxy(PermissionedResolverImpl) -> resolver, initialize(Grant[{admin, SET_TEXT|SET_ADDR|CLEAR|UPGRADE}], calls: [])",
      "2. deployProxy(UserRegistryImpl)        -> namespace subname registry, initialize(Grant[{admin, REGISTRAR|RENEW|UNREGISTER|UPGRADE}])",
      `3. mockUSDC.mint(admin, price) -> approve(ETHRegistrar) -> commit -> register('${namespace}', subregistry=UserRegistry, resolver=Resolver)`,
      `4. UserRegistry.register('${agent}', owner, resolver, agentRoleBitmap, expiry)  // ERC-1155 identity token`,
      `5. resolver.setText(dnsEncode('${agent}.${namespace}.eth'), key, value)           // the trust records`,
      "6. walk ETHRegistry -> UserRegistry -> resolver.resolve(dnsEncode(name), text()) // the buyer's pre-pay check",
    ],
    roleBitmaps: {
      namespaceRoot: "0x" + NAMESPACE_ROOT_ROLES.toString(16),
      agentToken: "0x" + AGENT_TOKEN_ROLES.toString(16),
      resolverRoot: "0x" + RESOLVER_ROOT_ROLES.toString(16),
    },
    paymentToken,
    duration: duration.toString() + "s (1 year)",
  };
}

// ---------------------------------------------------------------------------
// Live mode (lazy ethers import so the demo stays zero-dependency).
// ABIs mirror the *deployed* contracts (@ensdomains/ensjs-abi, src/v2).
// ---------------------------------------------------------------------------
const FACTORY_ABI = [
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)",
  "function predictProxyAddress(address deployer, uint256 salt) view returns (address)",
];
// IEACGrantInitializable.initialize(Grant[] grants) — selector 0x37cb53a8
const USER_REGISTRY_ABI = [
  "function initialize((address account, uint256 roleBitmap)[] grants)",
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)",
  "function getResolver(string label) view returns (address)",
];
// PermissionedResolver.initialize(Grant[] grants, bytes[] calls) — selector 0x33cc44a0
const RESOLVER_ABI = [
  "function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)",
  "function setText(bytes name, string key, string value)", // selector 0xc7279f88
  "function resolve(bytes name, bytes data) view returns (bytes)",
];
const ETH_REGISTRY_ABI = [
  "function getSubregistry(string label) view returns (address)",
  "function getResolver(string label) view returns (address)",
];
const REGISTRAR_ABI = [
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)",
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
];
const ERC20_ABI = [
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
];
// v1-profile text getter, passed through resolver.resolve() (IExtendedResolver)
const TEXT_GETTER_ABI = ["function text(bytes32 node, string key) view returns (string)"];

async function wallet(ethers) {
  const { ENS_RPC, ENS_PRIVATE_KEY } = process.env;
  if (!ENS_RPC || !ENS_PRIVATE_KEY) {
    throw new Error("--setup/--issue/--resolve need ENS_RPC (Sepolia) and ENS_PRIVATE_KEY in .env");
  }
  const provider = new ethers.JsonRpcProvider(ENS_RPC);
  return new ethers.Wallet(ENS_PRIVATE_KEY, provider);
}

// keccak256(abi.encode(label, owner, secret, subregistry, resolver, duration, referrer))
// — mirrors ETHRegistrar.makeCommitment on-chain.
function makeCommitment(ethers, p) {
  return ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
    ["string", "address", "bytes32", "address", "address", "uint64", "bytes32"],
    [p.label, p.owner, p.secret, p.subregistry, p.resolver, p.duration, p.referrer]
  ));
}

async function setup(ethers, ns) {
  const w = await wallet(ethers);
  const factory = new ethers.Contract(ENSV2_SEPOLIA.verifiableFactory, FACTORY_ABI, w);
  const registrar = new ethers.Contract(ENSV2_SEPOLIA.ethRegistrar, REGISTRAR_ABI, w);
  const token = new ethers.Contract(process.env.ENS_PAYMENT_TOKEN || ENSV2_SEPOLIA.mockUsdc, ERC20_ABI, w);

  if (!(await registrar.isAvailable(ns))) {
    throw new Error(`"${ns}.eth" is not available on Sepolia — pick another ENS_NAMESPACE_LABEL.`);
  }

  // proxy addresses are CREATE2-deterministic: predict, deploy only if absent
  const deploy = async (impl, salt, data) => {
    const predicted = await factory.predictProxyAddress(w.address, salt);
    if ((await w.provider.getCode(predicted)) !== "0x") {
      console.log(`  ${predicted} already deployed — skipping`);
      return predicted;
    }
    await (await factory.deployProxy(impl, salt, data)).wait();
    return predicted;
  };

  // 1. resolver proxy — per-account Permissioned Resolver, Grant[]-initialized
  const resolverData = new ethers.Interface(RESOLVER_ABI).encodeFunctionData("initialize", [
    [{ account: w.address, roleBitmap: RESOLVER_ROOT_ROLES }], [],
  ]);
  const resolver = await deploy(ENSV2_SEPOLIA.permissionedResolverImpl, 1n, resolverData);

  // 2. UserRegistry proxy — the namespace's subname registry
  const registryData = new ethers.Interface(USER_REGISTRY_ABI).encodeFunctionData("initialize", [
    [{ account: w.address, roleBitmap: NAMESPACE_ROOT_ROLES }],
  ]);
  const userRegistry = await deploy(ENSV2_SEPOLIA.userRegistryImpl, 2n, registryData);

  console.log("  resolver proxy:", resolver);
  console.log("  user registry :", userRegistry);

  // 3. register <ns>.eth: mint + approve mock USDC, commit, wait, register
  const duration = ONE_YEAR;
  const { base, premium } = await registrar.getRegisterPrice(ns, duration, await token.getAddress());
  const price = base + premium;
  console.log(`  register price : ${ethers.formatUnits(price, 6)} mock USDC`);
  await (await token.mint(w.address, price)).wait();
  await (await token.approve(ENSV2_SEPOLIA.ethRegistrar, price)).wait();

  const secret = ethers.hexlify(ethers.randomBytes(32));
  const commitment = makeCommitment(ethers, {
    label: ns, owner: w.address, secret,
    subregistry: userRegistry, resolver, duration, referrer: ethers.ZeroHash,
  });
  await (await registrar.commit(commitment)).wait();
  console.log("  committed; waiting 90s for the commitment to age…");
  await new Promise((r) => setTimeout(r, 95000));

  await (await registrar.register(ns, w.address, secret, userRegistry, resolver, duration, await token.getAddress(), ethers.ZeroHash)).wait();
  console.log(`  registered ${ns}.eth — subregistry=UserRegistry, resolver=Resolver`);

  return { resolver, userRegistry };
}

async function issue(ethers, label, { resolver, userRegistry }, records, ns) {
  const w = await wallet(ethers);
  const reg = new ethers.Contract(userRegistry, USER_REGISTRY_ABI, w);
  const res = new ethers.Contract(resolver, RESOLVER_ABI, w);
  const fullName = `${label}.${ns}.eth`;

  // 4. the agent's subname, as an ERC-1155 token with its own role bitmap
  const expiry = BigInt(Math.floor(Date.now() / 1000)) + ONE_YEAR;
  const tx = await reg.register(label, w.address, ethers.ZeroAddress, resolver, AGENT_TOKEN_ROLES, expiry);
  await tx.wait();
  console.log(`  issued ${fullName} (ERC-1155 identity token, transferable)`);

  // 5. the trust records, keyed by DNS-encoded name
  const nameBytes = dnsEncode(fullName);
  for (const [key, value] of Object.entries(records)) {
    if (!value || ["url", "com.twitter", "avatar"].includes(key)) continue;
    const t = await res.setText(nameBytes, key, String(value));
    await t.wait();
    console.log(`  set ${key} = ${value}`);
  }
  console.log(`\nProfile live: ${fullName}`);
}

async function resolve(ethers, name) {
  const w = await wallet(ethers);
  const provider = w.provider;
  const [agent, ns] = name.replace(/\.eth$/, "").split(".");
  const ethReg = new ethers.Contract(ENSV2_SEPOLIA.ethRegistry, ETH_REGISTRY_ABI, provider);
  const userRegistry = await ethReg.getSubregistry(ns);
  if (userRegistry === ethers.ZeroAddress) throw new Error(`no subregistry under ${ns}.eth — run --setup first`);
  const reg = new ethers.Contract(userRegistry, USER_REGISTRY_ABI, provider);
  const resolver = await reg.getResolver(agent);
  if (resolver === ethers.ZeroAddress) throw new Error(`no resolver for ${name} — run --issue first`);
  const res = new ethers.Contract(resolver, RESOLVER_ABI, provider);
  const getter = new ethers.Interface(TEXT_GETTER_ABI);
  const node = ethers.namehash(name);
  console.log(`\nResolving ${name} via ${resolver} (registry walk, no indexer):\n`);
  for (const key of ["bond.contract", "bond.hcs.topic", "bond.reliability.pct", "bond.reliability.delivered", "bond.reliability.missed", "bond.next.bond.usdc"]) {
    const inner = getter.encodeFunctionData("text", [node, key]);
    const raw = await res.resolve(dnsEncode(name), inner);
    const value = getter.decodeFunctionResult("text", raw)[0];
    console.log(`  ${key.padEnd(28)} ${value}`);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  const mode = process.argv[2] || "--show";
  const arg = process.argv[3];
  const ns = process.env.ENS_NAMESPACE_LABEL || "bondagent";
  const agent = process.env.ENS_AGENT_LABEL || arg || "bondbot";

  const records = buildRecords({
    ens: `${agent}.${ns}.eth`,
    contractAddress: process.env.CONTRACT_ADDRESS,
    hcsTopic: process.env.HCS_TOPIC_ID,
    stats: { delivered: 0, missed: 0, total: 0, bondTotal: 0n },
    price: process.env.JOB_PRICE || "100",
  });

  if (mode === "--show") {
    console.log("\nENSv2 namespace plan\n");
    console.log(JSON.stringify(plan({ namespace: ns, agent }), null, 2));
    console.log(`\nTrust records for ${agent}.${ns}.eth:\n`);
    for (const [k, v] of Object.entries(records)) {
      if (!["url", "com.twitter", "avatar"].includes(k)) console.log(`  ${k.padEnd(28)} ${v}`);
    }
    console.log(`\nDNS-encoded ${agent}.${ns}.eth: ${dnsEncode(agent + "." + ns + ".eth")}`);
    console.log("\nDry-run only. Setup with: node src/ensv2.js --setup  (needs ENS_RPC/ENS_PRIVATE_KEY + ethers)");
    return;
  }

  let ethers;
  try {
    ethers = require("ethers");
  } catch {
    console.error("Live mode: npm i ethers"); process.exit(1);
  }

  if (mode === "--setup") {
    console.log(`\nStanding up the ${ns}.eth namespace on ENSv2/Sepolia…\n`);
    const out = await setup(ethers, ns);
    console.log(`\nSave these in .env:\n  ENS_RESOLVER=${out.resolver}\n  ENS_USER_REGISTRY=${out.userRegistry}`);
  } else if (mode === "--issue") {
    const resolver = process.env.ENS_RESOLVER, userRegistry = process.env.ENS_USER_REGISTRY;
    if (!resolver || !userRegistry) { console.error("--issue needs ENS_RESOLVER and ENS_USER_REGISTRY from --setup in .env"); process.exit(1); }
    console.log(`\nIssuing ${agent}.${ns}.eth…\n`);
    await issue(ethers, agent, { resolver, userRegistry }, records, ns);
  } else if (mode === "--resolve") {
    await resolve(ethers, arg || `${agent}.${ns}.eth`);
  } else {
    console.error("modes: --show | --setup | --issue [label] | --resolve [name]");
    process.exit(1);
  }
}

if (require.main === module) main();
module.exports = {
  ENSV2_SEPOLIA, REGISTRY_ROLES, RESOLVER_ROLES, NAMESPACE_ROOT_ROLES, AGENT_TOKEN_ROLES,
  RESOLVER_ROOT_ROLES, plan, makeCommitment, dnsEncode,
};
