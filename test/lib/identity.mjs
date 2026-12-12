import assert from "node:assert/strict";
import { createHash } from "node:crypto";
export const app="https://wakewords.iterate.com";
export const auth={authorization:"Bearer operator"};
export const access={
  bindings:{WAKEWORD_OWNERS:JSON.stringify({computer:["operator"],iterate:["operator"]})},
  outboundService:async request=>{
    const url=new URL(request.url);
    assert.equal(url.origin,"https://iterate.iterate.com");
    if (url.pathname==="/oauth2/token") {
      const data=new URLSearchParams(await request.text());
      assert.equal(data.get("client_id"),app);
      assert.equal(data.get("redirect_uri"),app+"/");
      assert.equal(data.get("resource"),app);
      const challenge=createHash("sha256").update(data.get("code_verifier")).digest("base64url");
      if(data.get("code")!==challenge) return new Response("",{status:400});
      return Response.json({access_token:"operator",expires_in:3600});
    }
    assert.equal(url.pathname,"/oauth2/userinfo");
    assert.equal(url.searchParams.get("resource"),app);
    const sub=request.headers.get("authorization")?.slice(7);
    return Response.json({sub,member:sub!=="guest",resource:sub==="wrong"?"https://elsewhere.example":app});
  },
};
