import 'server-only';
import { noStoreHeaders } from '@/lib/admin/auth';

export function emailPreferencePage(title: string, content: string, status = 200) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${title} | AI EARN</title><style>html{color-scheme:light dark}body{font:16px system-ui;margin:0;background:#f6f5ef;color:#181715}main{box-sizing:border-box;max-width:520px;margin:8vh auto;padding:28px;background:white;border-top:6px solid #f4c430;border-radius:12px}label{display:block;margin:12px 0}button{font:inherit;font-weight:700;border:1px solid #8e7419;border-radius:6px;padding:9px 12px;margin:8px 8px 0 0;background:#f4c430;color:#181715;cursor:pointer}a{color:inherit}@media(prefers-color-scheme:dark){body{background:#161616;color:#f9f8f2}main{background:#242424}}@media(max-width:550px){main{margin:16px}}</style></head><body><main><p><a href="/">AI EARN</a></p><h1>${title}</h1>${content}</main></body></html>`, { status, headers: {
    ...noStoreHeaders(), 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  } });
}
