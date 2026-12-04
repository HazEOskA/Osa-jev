"use strict";
const {createPublicKey,verify}=require("node:crypto");
const ISSUER="https://oidc.vercel.com/osabarca-1680s-projects";
const CLAIMS=Object.freeze({
 iss:ISSUER,aud:"https://vercel.com/osabarca-1680s-projects",
 sub:"owner:osabarca-1680s-projects:project:killer-chaos:environment:production",
 owner:"osabarca-1680s-projects",owner_id:"team_inMcYbSrBTyul3ppWT7KixgI",
 project:"killer-chaos",project_id:"prj_H0cVIyloxZjZFgNZpmktT2l7FFI1",environment:"production"
});
const JWKS_URL=ISSUER+"/.well-known/jwks";
let cached=null;
const decode=s=>JSON.parse(Buffer.from(s,"base64url").toString("utf8"));
async function keys(fetcher=fetch){
 if(cached&&cached.until>Date.now())return cached.keys;
 const r=await fetcher(JWKS_URL,{redirect:"error",cache:"no-store",signal:AbortSignal.timeout(5000)});
 if(!r.ok)throw Error("OIDC_JWKS_UNAVAILABLE");
 const raw=await r.text();if(raw.length>100000)throw Error("OIDC_JWKS_LIMIT");
 const x=JSON.parse(raw);if(!Array.isArray(x.keys)||x.keys.length>30)throw Error("OIDC_JWKS_INVALID");
 cached={until:Date.now()+300000,keys:x.keys};return x.keys;
}
async function verifyKillerChaos(header,getKeys=keys,now=Math.floor(Date.now()/1000)){
 try{
  if(typeof header!=="string"||!header.startsWith("Bearer ")||header.length>12000)return false;
  const token=header.slice(7),parts=token.split(".");
  if(parts.length!==3||!parts.every(p=>/^[A-Za-z0-9_-]+$/.test(p)))return false;
  const [a,b,c]=parts,h=decode(a),p=decode(b);
  if(h.alg!=="RS256"||typeof h.kid!=="string"||h.kid.length>200||h.crit!==undefined)return false;
  for(const [key,value] of Object.entries(CLAIMS)){if(p[key]!==value)return false;}
  if(!Number.isInteger(p.exp)||!Number.isInteger(p.iat)||p.exp<=now||p.iat>now+30||p.exp-p.iat>7200||p.exp<=p.iat)return false;
  if(p.nbf!==undefined&&(!Number.isInteger(p.nbf)||p.nbf>now+30))return false;
  const matches=(await getKeys()).filter(k=>k.kid===h.kid&&k.kty==="RSA"&&(!k.alg||k.alg==="RS256")&&(!k.use||k.use==="sig"));
  if(matches.length!==1)return false;
  const pub=createPublicKey({key:matches[0],format:"jwk"});
  return verify("RSA-SHA256",Buffer.from(a+"."+b),pub,Buffer.from(c,"base64url"));
 }catch{return false;}
}
module.exports={verifyKillerChaos,CLAIMS};
