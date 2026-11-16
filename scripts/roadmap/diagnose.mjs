// Read-only diagnostics. Run with node --env-file=.env.local.
// Never print credentials, raw backend errors, personal rows or project URLs.
const hosts = ['https://testing--aiearnchat.netlify.app', 'https://aiearn.chat'];
for (const host of hosts) {
  for (const path of ['/roadmap', '/api/public/roadmap/supply']) {
    try {
      const response = await fetch(host + path, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
      const json = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
      console.log(JSON.stringify({ target: host.includes('testing--') ? 'testing' : 'production', path, httpStatus: response.status, redirected: response.status >= 300 && response.status < 400, contentType: response.headers.get('content-type')?.split(';')[0] || null, jsonStatus: ['verified','unavailable','unreconciled'].includes(json?.status) ? json.status : null, publicFieldNames: json ? Object.keys(json).filter(k => ['status','dataTimestamp','totalSupply','circulatingSupply','totalBurned','stakedLocked'].includes(k)) : null }));
    } catch { console.log(JSON.stringify({ target: host.includes('testing--') ? 'testing' : 'production', path, diagnostic: 'NETWORK_UNAVAILABLE' })); }
  }
}
const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/,'');
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
console.log(JSON.stringify({ target: 'local-server-config', hasUrl: Boolean(url), hasServiceKey: Boolean(key), publicAndServerProjectMatch: !process.env.SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL.replace(/\/$/,'') === process.env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/$/,'') }));
if (url && key) {
  for (const name of ['get_public_diamond_totals', 'get_public_roadmap_supply']) {
    try {
      const response = await fetch(`${url}/rest/v1/rpc/${name}`, { method:'POST', headers:{apikey:key, Authorization:`Bearer ${key}`, 'Content-Type':'application/json'}, body:'{}', signal:AbortSignal.timeout(15_000) });
      const json = await response.json().catch(()=>null);
      console.log(JSON.stringify({ target:'configured-supabase', function:name, httpStatus:response.status, code: typeof json?.code === 'string' && /^[A-Z0-9]{4,10}$/.test(json.code) ? json.code : undefined, status:['verified','unreconciled','unavailable'].includes(json?.status) ? json.status : undefined, hasMinted: typeof json?.totalDiamondsMinted === 'string', hasBurned: typeof json?.totalDiamondsBurned === 'string' }));
    } catch { console.log(JSON.stringify({target:'configured-supabase', function:name, diagnostic:'NETWORK_UNAVAILABLE'})); }
  }
}

// Compare public deployment totals with the configured project's existing RPC.
// Equality is supporting evidence, not privileged inspection of Netlify env vars.
if (url && key) {
  try {
    const authoritativeResponse = await fetch(`${url}/rest/v1/rpc/get_public_diamond_totals`, { method:'POST', headers:{apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(15_000) });
    const authoritative = await authoritativeResponse.json();
    for (const host of hosts) {
      const page = await fetch(host + '/roadmap', { signal:AbortSignal.timeout(15_000) });
      const html = await page.text();
      const paths = [...new Set([...html.matchAll(/src="([^" ]*\/_next\/static\/[^" ]+\.js)"/g)].map(match => match[1]))].slice(0,25);
      let clientProjectMatch = false;
      for (const path of paths) {
        const target = new URL(path,host);
        if (target.origin !== host) continue;
        const script = await fetch(target,{signal:AbortSignal.timeout(10_000)});
        const source = await script.text();
        if (source.includes(new URL(url).hostname)) clientProjectMatch = true;
      }
      const totalsResponse = await fetch(host + '/api/leaderboard/payouts?limit=1',{signal:AbortSignal.timeout(15_000)});
      const totals = await totalsResponse.json().catch(()=>null);
      console.log(JSON.stringify({target:host.includes('testing--')?'testing':'production',existingTotalsHttpStatus:totalsResponse.status,clientProjectMatchesConfiguredProject:clientProjectMatch,existingMintedAndBurnedMatchConfiguredProject:totals?.diamondTotals?.totalDiamondsMinted===authoritative.totalDiamondsMinted && totals?.diamondTotals?.totalDiamondsBurned===authoritative.totalDiamondsBurned}));
    }
  } catch { console.log(JSON.stringify({target:'deployment-comparison',diagnostic:'COMPARISON_UNAVAILABLE'})); }
}
