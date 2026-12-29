"use strict";

function ipv4ToNumber(value) {
  const parts=String(value||"").split(".");
  if(parts.length!==4)return null;
  let result=0;
  for(const part of parts){
    if(!/^(0|[1-9][0-9]{0,2})$/.test(part))return null;
    const octet=Number(part);
    if(octet>255)return null;
    result=((result<<8)|octet)>>>0;
  }
  return result>>>0;
}

function numberToIpv4(value) {
  const number=Number(value)>>>0;
  return [number>>>24,(number>>>16)&255,(number>>>8)&255,number&255].join(".");
}

function parsePrivateIPv4Cidr(value) {
  const match=String(value||"").trim().match(/^((?:[0-9]{1,3}\\.){3}[0-9]{1,3})\\/(1[6-9]|2[0-9])$/);
  if(!match)return null;
  const ip=ipv4ToNumber(match[1]);
  const prefix=Number(match[2]);
  if(ip===null||prefix<16||prefix>29)return null;
  const firstOctet=ip>>>24;
  const secondOctet=(ip>>>16)&255;
  const isPrivate=firstOctet===10 ||
    (firstOctet===172&&secondOctet>=16&&secondOctet<=31) ||
    (firstOctet===192&&secondOctet===168);
  if(!isPrivate)return null;
  const mask=(0xffffffff << (32-prefix))>>>0;
  const network=(ip&mask)>>>0;
  const broadcast=(network|(~mask>>>0))>>>0;
  return Object.freeze({
    cidr:numberToIpv4(network)+"/"+prefix,
    prefix,
    network,
    gateway:network+1,
    firstClient:network+2,
    broadcast,
    gatewayAddress:numberToIpv4(network+1)+"/"+prefix,
    allowedIps:numberToIpv4(network)+"/"+prefix
  });
}

function allocateOverlayAddress(cidr,usedAddresses=[]) {
  const range=typeof cidr==="string"?parsePrivateIPv4Cidr(cidr):cidr;
  if(!range)throw new TypeError("N_INTERNET_WIREGUARD_CIDR must be an unused RFC1918 IPv4 subnet from /16 through /29");
  const used=new Set((Array.isArray(usedAddresses)?usedAddresses:[]).map(value=>String(value||"").split("/")[0]));
  for(let address=range.firstClient;address<range.broadcast;address+=1){
    const candidate=numberToIpv4(address);
    if(!used.has(candidate))return candidate;
  }
  throw Object.assign(new Error("The configured N-Internet overlay subnet has no free node addresses."),{code:"N_INTERNET_OVERLAY_SUBNET_EXHAUSTED"});
}

module.exports={ipv4ToNumber,numberToIpv4,parsePrivateIPv4Cidr,allocateOverlayAddress};
