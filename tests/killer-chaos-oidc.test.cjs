"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const{generateKeyPairSync,sign}=require("node:crypto");
const{verifyKillerChaos,CLAIMS}=require("../lib/killer-chaos-oidc.cjs");
const{privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048});
const now=1800000000,key={...publicKey.export({format:"jwk"}),kid:"fixture",alg:"RS256",use:"sig"};
const enc=v=>Buffer.from(JSON.stringify(v)).toString("base64url");
function jwt(overrides={},header={}){
 const a=enc({alg:"RS256",kid:"fixture",typ:"JWT",...header}),b=enc({...CLAIMS,iat:now-60,nbf:now-60,exp:now+3540,...overrides});
 return "Bearer "+a+"."+b+"."+sign("RSA-SHA256",Buffer.from(a+"."+b),privateKey).toString("base64url");
}
test("OIDC: accepts only signed KILL CHAOS production identity",async()=>{
 const get=async()=>[key];
 assert.equal(await verifyKillerChaos(jwt(),get,now),true);
 assert.equal(await verifyKillerChaos(jwt({iat:now,nbf:now,exp:now+7200}),get,now),true);
 assert.equal(await verifyKillerChaos(jwt({iat:now,nbf:now,exp:now+7201}),get,now),false);
 for(const p of [{project:"other"},{project_id:"other"},{environment:"preview"},{owner_id:"other"},{iss:"https://wrong.invalid"},{aud:"wrong"},{sub:"wrong"},{exp:now-1},{nbf:now+100},{iat:now+100},{exp:now+99999}]){
  assert.equal(await verifyKillerChaos(jwt(p),get,now),false);
 }
 assert.equal(await verifyKillerChaos(jwt({}, {alg:"none"}),get,now),false);
 assert.equal(await verifyKillerChaos(jwt({}, {kid:"other"}),get,now),false);
 const parts=jwt().split(".");parts[2]="AAAA";assert.equal(await verifyKillerChaos(parts.join("."),get,now),false);
 assert.equal(await verifyKillerChaos("Bearer invalid",get,now),false);
 assert.equal(await verifyKillerChaos(jwt(),async()=>{throw Error("network")},now),false);
});
