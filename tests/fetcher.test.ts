import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "@/components/fetcher";

afterEach(()=>vi.unstubAllGlobals());
describe("API error responses",()=>{
  it("requests JSON and preserves the PayPal permission message and status",async()=>{
    const fetchMock=vi.fn().mockResolvedValue(new Response(JSON.stringify({error:"Enable Transaction Search",code:"PAYPAL_PERMISSION_DENIED"}),{status:403}));
    vi.stubGlobal("fetch",fetchMock);
    await expect(api("/api/paypal/sync",{method:"POST"})).rejects.toMatchObject({message:"Enable Transaction Search",status:403,code:"PAYPAL_PERMISSION_DENIED"});
    expect(fetchMock.mock.calls[0][1].headers.Accept).toBe("application/json");
  });
  it("handles structured Cloudflare errors without converting objects to [object Object]",async()=>{
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(JSON.stringify({title:"Bad Gateway",detail:"Origin unavailable",error:{category:"origin"}}),{status:502})));
    await expect(api("/api/paypal/sync",{method:"POST"})).rejects.toMatchObject({message:"Origin unavailable",status:502});
  });
  it("handles non-JSON gateway failures",async()=>{
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response("<html>Bad Gateway</html>",{status:502})));
    await expect(api("/api/paypal/sync",{method:"POST"})).rejects.toBeInstanceOf(ApiError);
  });
  it("preserves domain-level responses which callers handle themselves",async()=>{
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(JSON.stringify({ok:false,error:"Needs review"}),{status:400})));
    expect(await api("/api/test")).toEqual({ok:false,error:"Needs review"});
  });
});
