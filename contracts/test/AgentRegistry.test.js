const { expect } = require("chai");
const { ethers } = require("hardhat");

const b32 = (s) => ethers.encodeBytes32String(s);
const s32 = (b) => ethers.decodeBytes32String(b);

describe("AgentRegistry", () => {
  let reg, op1, op2;

  beforeEach(async () => {
    [, op1, op2] = await ethers.getSigners();
    reg = await (await ethers.getContractFactory("AgentRegistry")).deploy();
  });

  it("registers an agent and appears in snapshot", async () => {
    await reg.connect(op1).register(b32("alpha.eth"), b32("http://localhost:3100"));
    const s = await reg.snapshot();
    expect(s.operators).to.have.length(1);
    expect(s32(s.ensNames[0])).to.equal("alpha.eth");
    expect(s32(s.endpoints[0])).to.equal("http://localhost:3100");
    expect(s.delivered[0]).to.equal(0n);
  });

  it("rejects double registration", async () => {
    await reg.connect(op1).register(b32("alpha.eth"), b32("http://a"));
    await expect(reg.connect(op1).register(b32("beta.eth"), b32("http://b"))).to.be.revertedWith("already registered");
  });

  it("rejects empty ens", async () => {
    await expect(reg.connect(op1).register(b32(""), b32("http://a"))).to.be.revertedWith("ens required");
  });

  it("rejects outcome from unregistered key", async () => {
    await expect(reg.connect(op2).recordOutcome(true)).to.be.revertedWith("not registered");
  });

  it("counts outcomes per agent", async () => {
    await reg.connect(op1).register(b32("alpha.eth"), b32("http://a"));
    await reg.connect(op1).recordOutcome(true);
    await reg.connect(op1).recordOutcome(true);
    await reg.connect(op1).recordOutcome(false);
    const s = await reg.snapshot();
    expect(s.delivered[0]).to.equal(2n);
    expect(s.missed[0]).to.equal(1n);
  });

  it("updates endpoint without touching stats", async () => {
    await reg.connect(op1).register(b32("alpha.eth"), b32("http://a"));
    await reg.connect(op1).recordOutcome(true);
    await reg.connect(op1).updateEndpoint(b32("http://b"));
    const s = await reg.snapshot();
    expect(s32(s.endpoints[0])).to.equal("http://b");
    expect(s.delivered[0]).to.equal(1n);
  });

  it("authority removes an agent", async () => {
    const [auth] = await ethers.getSigners();
    await reg.connect(op1).register(b32("alpha.eth"), b32("http://a"));
    await reg.connect(op2).register(b32("beta.eth"), b32("http://b"));
    await reg.connect(auth).remove(op1.address);
    const s = await reg.snapshot();
    expect(s.operators).to.have.length(1);
    expect(s32(s.ensNames[0])).to.equal("beta.eth");
    await expect(reg.connect(op1).recordOutcome(true)).to.be.revertedWith("not registered");
  });
});
