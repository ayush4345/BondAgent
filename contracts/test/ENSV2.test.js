const { expect } = require("chai");
const { ethers } = require("hardhat");

const {
  ENSV2_SEPOLIA,
  REGISTRY_ROLES,
  RESOLVER_ROLES,
  NAMESPACE_ROOT_ROLES,
  AGENT_TOKEN_ROLES,
  RESOLVER_ROOT_ROLES,
  plan,
  makeCommitment,
  dnsEncode,
} = require("../../agent/src/ensv2.js");

describe("ENSV2 namespace bootstrap (agent/src/ensv2.js)", () => {
  it("uses the canonical ENSv2 Sepolia deployment", () => {
    expect(ENSV2_SEPOLIA.ethRegistry).to.equal("0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4");
    expect(ENSV2_SEPOLIA.ethRegistrar).to.equal("0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3");
    expect(ENSV2_SEPOLIA.verifiableFactory).to.equal("0xda70306c98e97ece36f997a21368e53298572991");
    expect(ENSV2_SEPOLIA.permissionedResolverImpl).to.equal("0x115eb53f0c60696633855f90b138178fb40b2b2c");
    expect(ENSV2_SEPOLIA.userRegistryImpl).to.equal("0x0822d199699f0a9d378617817a1439663234a126");
  });

  it("packs roles on the nybble grid (role N = 1 << 4N, admin = role << 128)", () => {
    expect(REGISTRY_ROLES.REGISTRAR).to.equal(1n << 0n);
    expect(REGISTRY_ROLES.SET_RESOLVER).to.equal(1n << 24n);
    expect(REGISTRY_ROLES.CAN_TRANSFER_ADMIN).to.equal((1n << 28n) << 128n);
    expect(RESOLVER_ROLES.SET_TEXT).to.equal(1n << 4n);
    expect(RESOLVER_ROLES.CLEAR).to.equal(1n << 32n);
  });

  it("grants the namespace root registrar+renew+unregister+upgrade (with admins)", () => {
    for (const role of [
      REGISTRY_ROLES.REGISTRAR, REGISTRY_ROLES.RENEW,
      REGISTRY_ROLES.UNREGISTER, REGISTRY_ROLES.UPGRADE,
    ]) {
      expect(NAMESPACE_ROOT_ROLES & role).to.equal(role);
      expect(NAMESPACE_ROOT_ROLES & (role << 128n)).to.equal(role << 128n);
    }
    // but not the .eth registration bitmap the registrar hardcodes
    expect(NAMESPACE_ROOT_ROLES & REGISTRY_ROLES.SET_SUBREGISTRY).to.equal(0n);
  });

  it("makes the agent identity token transferable (ERC-1155) but not a registrar", () => {
    expect(AGENT_TOKEN_ROLES & REGISTRY_ROLES.CAN_TRANSFER_ADMIN).to.equal(REGISTRY_ROLES.CAN_TRANSFER_ADMIN);
    expect(AGENT_TOKEN_ROLES & REGISTRY_ROLES.SET_RESOLVER).to.equal(REGISTRY_ROLES.SET_RESOLVER);
    expect(AGENT_TOKEN_ROLES & REGISTRY_ROLES.REGISTRAR).to.equal(0n);
  });

  it("grants the resolver root text+addr+clear+upgrade (with admins)", () => {
    for (const role of [
      RESOLVER_ROLES.SET_TEXT, RESOLVER_ROLES.SET_ADDR,
      RESOLVER_ROLES.CLEAR, RESOLVER_ROLES.UPGRADE,
    ]) {
      expect(RESOLVER_ROOT_ROLES & role).to.equal(role);
      expect(RESOLVER_ROOT_ROLES & (role << 128n)).to.equal(role << 128n);
    }
  });

  it("resolves record nodes with the standard ENSIP-1 namehash", () => {
    const keccak = (h) => ethers.keccak256(h);
    // independent ENSIP-1 implementation (labels processed right to left)
    const namehash = (name) => name === ""
      ? ethers.ZeroHash
      : name.split(".").reduceRight((node, label) =>
          keccak(ethers.concat([node, keccak(ethers.toUtf8Bytes(label))])), ethers.ZeroHash);
    expect(ethers.namehash("bondbot.bondagent.eth")).to.equal(namehash("bondbot.bondagent.eth"));
    expect(ethers.namehash("bondbot.bondagent.eth")).to.not.equal(ethers.namehash("bondagent.eth"));
  });

  it("binds every registration parameter into the commitment (front-running guard)", () => {
    const p = {
      label: "bondagent", owner: "0x000000000000000000000000000000000000c0de",
      secret: ethers.id("secret"), subregistry: "0x0000000000000000000000000000000000000001",
      resolver: "0x0000000000000000000000000000000000000002",
      duration: 31536000n, referrer: ethers.ZeroHash,
    };
    const c = makeCommitment(ethers, p);
    expect(c).to.match(/^0x[0-9a-f]{64}$/);
    // keccak256(abi.encode(...)) per ETHRegistrar.makeCommitment
    expect(c).to.equal(ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
      ["string", "address", "bytes32", "address", "address", "uint64", "bytes32"],
      [p.label, p.owner, p.secret, p.subregistry, p.resolver, p.duration, p.referrer]
    )));
    // any changed parameter must change the commitment
    expect(makeCommitment(ethers, { ...p, label: "bondagent2" })).to.not.equal(c);
    expect(makeCommitment(ethers, { ...p, resolver: "0x0000000000000000000000000000000000000003" })).to.not.equal(c);
  });

  it("plans the six-step namespace flow", () => {
    const p = plan({});
    expect(p.namespace).to.equal("bondagent.eth");
    expect(p.agentName).to.equal("bondbot.bondagent.eth");
    expect(p.steps).to.have.length(6);
    expect(p.roleBitmaps.namespaceRoot).to.match(/^0x[0-9a-f]+$/);
    expect(p.duration).to.equal("31536000s (1 year)");
  });

  it("encodes the DEPLOYED contract ABI selectors (ensjs-abi, src/v2)", () => {
    const resolverInit = new ethers.Interface(["function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)"]);
    const userRegistryInit = new ethers.Interface(["function initialize((address account, uint256 roleBitmap)[] grants)"]);
    const setText = new ethers.Interface(["function setText(bytes name, string key, string value)"]);
    // selectors documented in @ensdomains/ensjs-abi
    expect(resolverInit.getFunction("initialize").selector).to.equal("0x33cc44a0");
    expect(userRegistryInit.getFunction("initialize").selector).to.equal("0x37cb53a8");
    expect(setText.getFunction("setText").selector).to.equal("0xc7279f88");
  });

  it("DNS-encodes names the way the deployed resolver keys records", () => {
    // bondbot.bondagent.eth -> [7]bondbot [9]bondagent [3]eth [0]
    expect(dnsEncode("bondbot.bondagent.eth")).to.equal(
      "0x07" + Buffer.from("bondbot").toString("hex") +
      "09" + Buffer.from("bondagent").toString("hex") +
      "03" + Buffer.from("eth").toString("hex") + "00"
    );
    expect(dnsEncode("bondagent.eth")).to.equal(
      "0x09" + Buffer.from("bondagent").toString("hex") +
      "03" + Buffer.from("eth").toString("hex") + "00"
    );
    // every label is length-prefixed and the name is null-terminated
    expect(dnsEncode("a.b.eth").endsWith("00")).to.be.true;
    expect(() => dnsEncode("bad..name.eth")).to.throw();
  });
});
