// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * AgentRegistry — on-chain directory of bonded AI agents.
 *
 * One entry per agent operator key: ENS name, service endpoint, and a
 * running deliver/miss record. The directory is the discovery layer for
 * BondAgent: buyers find agents here, agents prove they exist here.
 *
 * Registration is self-service: any operator key may register once.
 * Stats are currently self-reported by the operator (recordOutcome); the
 * honest end-state is a BondMarket hook writing outcomes directly, so the
 * record could not lie. The event stream here plus BondMarket's own events
 * make misreporting publicly detectable in the meantime.
 *
 * Flat snapshot() return keeps zero-dependency clients (the agent server
 * decodes eth_call results with plain JS) simple.
 */
contract AgentRegistry {
    struct Agent {
        address operator;
        string ensName;
        string endpoint;
        uint64 delivered;
        uint64 missed;
        uint64 registeredAt;
        uint64 lastActiveAt;
    }

    address public authority;
    mapping(address => Agent) private agents;
    address[] public keys;

    event Registered(address indexed operator, string ensName, string endpoint, uint64 timestamp);
    event EndpointUpdated(address indexed operator, string endpoint, uint64 timestamp);
    event Outcome(address indexed operator, bool delivered, uint64 timestamp);

    modifier onlyRegistered() {
        require(agents[msg.sender].registeredAt != 0, "not registered");
        _;
    }

    constructor() {
        authority = msg.sender;
    }

    function register(string calldata ensName, string calldata endpoint) external {
        require(agents[msg.sender].registeredAt == 0, "already registered");
        require(bytes(ensName).length > 0, "ens required");
        agents[msg.sender] = Agent({
            operator: msg.sender,
            ensName: ensName,
            endpoint: endpoint,
            delivered: 0,
            missed: 0,
            registeredAt: uint64(block.timestamp),
            lastActiveAt: uint64(block.timestamp)
        });
        keys.push(msg.sender);
        emit Registered(msg.sender, ensName, endpoint, uint64(block.timestamp));
    }

    function updateEndpoint(string calldata endpoint) external onlyRegistered {
        agents[msg.sender].endpoint = endpoint;
        agents[msg.sender].lastActiveAt = uint64(block.timestamp);
        emit EndpointUpdated(msg.sender, endpoint, uint64(block.timestamp));
    }

    /// Self-reported outcome of one settled job. Gated to the operator
    /// that registered; see the contract header for the trust note.
    function recordOutcome(bool delivered) external onlyRegistered {
        Agent storage a = agents[msg.sender];
        if (delivered) {
            a.delivered += 1;
        } else {
            a.missed += 1;
        }
        a.lastActiveAt = uint64(block.timestamp);
        emit Outcome(msg.sender, delivered, uint64(block.timestamp));
    }

    function remove(address operator) external {
        require(msg.sender == authority, "not authority");
        require(agents[operator].registeredAt != 0, "not registered");
        delete agents[operator];
        uint256 len = keys.length;
        for (uint256 i = 0; i < len; i++) {
            if (keys[i] == operator) {
                keys[i] = keys[len - 1];
                keys.pop();
                break;
            }
        }
    }

    function agentCount() external view returns (uint256) {
        return keys.length;
    }

    function getAgent(address operator) external view returns (Agent memory) {
        return agents[operator];
    }

    /// Flat arrays so thin clients can decode the eth_call result without
    /// chasing struct-offset pointers.
    function snapshot()
        external
        view
        returns (
            address[] memory operators,
            string[] memory ensNames,
            string[] memory endpoints,
            uint64[] memory delivered,
            uint64[] memory missed,
            uint64[] memory lastActiveAt
        )
    {
        uint256 n = keys.length;
        operators = new address[](n);
        ensNames = new string[](n);
        endpoints = new string[](n);
        delivered = new uint64[](n);
        missed = new uint64[](n);
        lastActiveAt = new uint64[](n);
        for (uint256 i = 0; i < n; i++) {
            Agent storage a = agents[keys[i]];
            operators[i] = a.operator;
            ensNames[i] = a.ensName;
            endpoints[i] = a.endpoint;
            delivered[i] = a.delivered;
            missed[i] = a.missed;
            lastActiveAt[i] = a.lastActiveAt;
        }
    }
}
