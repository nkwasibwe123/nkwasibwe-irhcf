"use strict";

const net=require("node:net");
const {parsePrivateIPv4Cidr,ipv4ToNumber}=require("./n-internet-overlay-addresses");

function validWireGuardPublicKey(value){
  if(typeof value!=="string"||!/^[A-Za-z0-9+/]{43}=$/.test(value))return false;
  try{
    const decoded=Buffer.from(value,"base64");
    return decoded.length===32&&decoded.toString("base64")===value;
  }catch{return false;}
}

function validateWireGuardEndpoint(value){
  const raw=String(value||"").trim();
  if(!raw||/\\s/.test(raw)||raw.includes("/")||raw.includes("@")||raw.includes("?")||raw.includes("#"))return null;
  let host="",port="";
  const ipv6=raw.match(/^\\[([0-9a-f:]+)\\]:(\\d{1,5})$/i);
  if(ipv6){
    if(net.isIP(ipv6[1])!==6)return null;
    host="["+ipv6[1]+"]";port=ipv6[2];
  }else{
    const match=raw.match(/^([^:]+):(\\d{1,5})$/);
    if(!match)return null;
    host=match[1];port=match[2];
    if(net.isIP(host)!==4&&!host.split(".").every(label=>label.length>0&&label.length<=63&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)))return null;
  }
  const portNumber=Number(port);
  if(!Number.isInteger(portNumber)||portNumber<1||portNumber>65535)return null;
  return host+":"+portNumber;
}

function buildWireGuardPeerPlan(input={}){
  const reasons=[];
  const range=parsePrivateIPv4Cidr(input.cidr);
  const serverPublicKey=String(input.serverPublicKey||"").trim();
  const endpoint=validateWireGuardEndpoint(input.endpoint);
  if(!range)reasons.push("wireguard_private_cidr_missing_or_invalid");
  if(!validWireGuardPublicKey(serverPublicKey))reasons.push("server_public_key_missing_or_invalid");
  if(!endpoint)reasons.push("wireguard_endpoint_missing_or_invalid");

  const activeNodes=(Array.isArray(input.nodes)?input.nodes:[]).filter(node=>node&&node.state==="active");
  if(activeNodes.length===0)reasons.push("no_active_nodes");
  const usedIps=new Set();
  const peers=[];
  const clients=[];
  const unassignedNodes=[];
  for(const node of activeNodes){
    const nodeId=String(node.node_id||"");
    const publicKey=String(node.wireguard_public_key||"");
    const overlayIp=String(node.overlay_ip||"").split("/")[0];
    if(!overlayIp){
      unassignedNodes.push({nodeId,nodeName:node.node_name||"Unnamed node",reason:"overlay_address_not_assigned"});
      continue;
    }
    const address=ipv4ToNumber(overlayIp);
    if(!range||address===null||address<=range.gateway||address>=range.broadcast||
      (address&((0xffffffff<<(32-range.prefix))>>>0))!==range.network){
      unassignedNodes.push({nodeId,nodeName:node.node_name||"Unnamed node",reason:"overlay_address_outside_configured_subnet"});
      continue;
    }
    if(usedIps.has(overlayIp)){
      unassignedNodes.push({nodeId,nodeName:node.node_name||"Unnamed node",reason:"duplicate_overlay_address"});
      continue;
    }
    if(!validWireGuardPublicKey(publicKey)){
      unassignedNodes.push({nodeId,nodeName:node.node_name||"Unnamed node",reason:"node_public_key_invalid"});
      continue;
    }
    usedIps.add(overlayIp);
    peers.push({
      nodeId,nodeName:node.node_name||"Unnamed node",
      publicKey,allowedIp:overlayIp+"/32"
    });
    if(range&&serverPublicKey&&endpoint){
      clients.push({
        nodeId,nodeName:node.node_name||"Unnamed node",
        config:[
          "[Interface]",
          "PrivateKey = <GENERATE_LOCALLY_ON_NODE>",
          "Address = "+overlayIp+"/32",
          "",
          "[Peer]",
          "PublicKey = "+serverPublicKey,
          "Endpoint = "+endpoint,
          "AllowedIPs = "+range.cidr,
          "PersistentKeepalive = 25"
        ].join("\n")
      });
    }
  }
  if(unassignedNodes.length)reasons.push("one_or_more_active_nodes_need_valid_overlay_addresses_or_public_keys");
  const serverPeers=peers.map(peer=>[
    "[Peer]",
    "# "+peer.nodeName+" ("+peer.nodeId+")",
    "PublicKey = "+peer.publicKey,
    "AllowedIPs = "+peer.allowedIp
  ].join("\n")).join("\n\n");
  const ready=reasons.length===0&&peers.length===activeNodes.length;
  return Object.freeze({
    ready,
    status:ready?"preview_ready":"not_ready",
    reasons,
    network:range?{cidr:range.cidr,gatewayAddress:range.gatewayAddress,endpoint}:null,
    serverInterfaceTemplate:range?[
      "[Interface]",
      "PrivateKey = <KEEP_SERVER_PRIVATE_KEY_ON_GATEWAY>",
      "Address = "+range.gatewayAddress,
      "ListenPort = "+(endpoint?Number(endpoint.slice(endpoint.lastIndexOf(":")+1)):51820)
    ].join("\n"):null,
    serverPeerConfig:serverPeers,
    clients,
    unassignedNodes,
    activeNodeCount:activeNodes.length,
    configuredPeerCount:peers.length,
    privateKeysIncluded:false,
    configurationApplied:false,
    networkForwardingActive:false,
    internetDefaultRouteIncluded:false
  });
}

module.exports={buildWireGuardPeerPlan,validateWireGuardEndpoint,validWireGuardPublicKey};
