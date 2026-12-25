import type { AndroidProjectFile } from "./types";

/**
 * Self-contained offline web UI served by the Android Host LocalWebServer over plain HTTP.
 * Bundles audited @noble/ciphers (AES-256-GCM with AAD), @noble/hashes (SHA-256), and
 * @noble/curves (P-256 ECDSA + ECDH) so full E2E encryption, signed host approvals,
 * pairwise SAS words, and IP+port-only ECDH pairing all work over http://<hotspot-ip>:<port>/
 * where browser crypto.subtle is unavailable.
 */
const OFFLINE_INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
<title>NATBeam Offline Hotspot</title>
<style>
  :root {
    --bg: #f6f7f9; --surface: #ffffff; --line: #e2e6ec; --ink: #0f172a;
    --ink2: #475569; --ink3: #64748b; --brand: #2563eb; --brand-h: #1d4ed8;
    --brand-s: #eff6ff; --ok: #059669; --warn: #d97706; --bad: #dc2626;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.45 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--ink); }
  header { background: var(--surface); border-bottom: 1px solid var(--line); padding: 14px 16px; }
  .wrap { max-width: 720px; margin: 0 auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
  .hdr { max-width: 720px; margin: 0 auto; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .brand { font-size: 17px; font-weight: 800; letter-spacing: -.02em; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .card { background: var(--surface); border: 1px solid var(--line); border-radius: 16px; padding: 16px; }
  .row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
  .pill { font-size: 12px; font-weight: 600; color: var(--ink2); }
  .pill.ok { color: var(--ok); } .pill.warn { color: var(--warn); } .pill.bad { color: var(--bad); }
  .meta { font-size: 12px; color: var(--ink3); margin-top: 4px; }
  .sas { font-size: 12px; font-weight: 700; color: var(--ink); margin-top: 6px; }
  .btn { appearance: none; border: 1px solid var(--line); background: var(--surface); color: var(--ink); border-radius: 10px; padding: 9px 14px; font-size: 13px; font-weight: 600; cursor: pointer; }
  .btn.primary { background: var(--brand); border-color: var(--brand); color: #fff; }
  .btn.primary:hover:not(:disabled) { background: var(--brand-h); }
  .btn.danger { color: var(--bad); border-color: #fecaca; }
  .btn:disabled { opacity: .45; cursor: not-allowed; }
  .drop { border: 1px dashed #cbd5e1; border-radius: 16px; padding: 24px 16px; text-align: center; background: var(--surface); }
  .drop.drag { border-color: var(--brand); background: var(--brand-s); }
  .list { display: flex; flex-direction: column; gap: 10px; margin-top: 10px; }
  .item { border-top: 1px solid var(--line); padding-top: 10px; }
  .item:first-child { border-top: 0; padding-top: 0; }
  .bar { height: 6px; border-radius: 999px; background: #e2e8f0; overflow: hidden; margin-top: 8px; }
  .bar > div { height: 100%; background: var(--brand); width: 0%; transition: width .12s linear; }
  .bar.ok > div { background: var(--ok); } .bar.bad > div { background: var(--bad); }
  textarea { width: 100%; border: 1px solid var(--line); border-radius: 10px; padding: 10px; font: inherit; font-size: 13px; resize: vertical; background: #f8fafc; }
  .note { background: #f8fafc; border: 1px solid var(--line); border-radius: 10px; padding: 9px 11px; }
  .hidden { display: none !important; }
</style>
</head>
<body>
<header>
  <div class="hdr">
    <div class="brand">NATBeam <span class="meta">Offline Hotspot</span></div>
    <div style="display:flex;align-items:center;gap:8px;">
      <span id="connState" class="pill warn">Connecting…</span>
      <button id="endBtn" class="btn danger" style="padding:6px 10px;font-size:12px;">End Session</button>
    </div>
  </div>
</header>
<main class="wrap">
  <section id="closedCard" class="card hidden" style="text-align:center;padding:28px 16px;">
    <div style="font-size:16px;font-weight:700;">Session closed</div>
    <p class="meta">Connections were closed and keys and in-memory files were cleared.</p>
    <button id="reconnectBtn" class="btn primary" style="margin-top:10px;">Reconnect</button>
  </section>

  <section id="activeWrap" style="display:flex;flex-direction:column;gap:12px;">
    <section class="card">
      <div class="row">
        <div>
          <div style="font-size:12px;color:var(--ink3);font-weight:600;">Protocol v3 · AES-256-GCM · ECDSA P-256 · <span id="modeLabel">Pairing</span></div>
          <div id="roomDisplay" class="mono" style="font-size:18px;font-weight:800;margin-top:2px;">—</div>
        </div>
        <div id="hostStatus" class="pill warn">Waiting for Host</div>
      </div>
      <div id="sasRow" class="sas mono hidden"></div>
      <div id="statusMsg" class="meta">Establishing encrypted hotspot session…</div>
    </section>

    <section id="dropZone" class="drop">
      <div style="font-size:15px;font-weight:700;">Send files to Host</div>
      <div class="meta">Encrypted end-to-end with chunk integrity binding before leaving this browser.</div>
      <input id="fileInput" type="file" multiple class="hidden" />
      <div style="margin-top:14px;">
        <button id="chooseBtn" class="btn primary" disabled>Choose Files</button>
      </div>
    </section>

    <section class="card">
      <div class="row">
        <strong style="font-size:14px;">Transfers</strong>
        <div style="display:flex;align-items:center;gap:8px;">
          <span id="txCount" class="mono meta" style="margin:0;">0</span>
          <button id="clearFinishedBtn" class="btn hidden" style="padding:5px 9px;font-size:11px;">Clear Finished</button>
        </div>
      </div>
      <div id="txList" class="list"><div class="meta">Sent and received files appear here.</div></div>
    </section>

    <section class="card">
      <div class="row" style="margin-bottom:8px;">
        <strong style="font-size:14px;">Shared Clipboard</strong>
      </div>
      <textarea id="noteInput" rows="2" placeholder="Paste text, links, or notes…" disabled></textarea>
      <div style="display:flex;justify-content:flex-end;margin-top:8px;">
        <button id="sendNoteBtn" class="btn primary" disabled>Send</button>
      </div>
      <div id="noteList" class="list"></div>
    </section>
  </section>
</main>
<script>(()=>{var Nf=Object.defineProperty;var kf=(t,e,f)=>e in t?Nf(t,e,{enumerable:!0,configurable:!0,writable:!0,value:f}):t[e]=f;var N=(t,e,f)=>kf(t,typeof e!="symbol"?e+"":e,f);function ze(t){return t instanceof Uint8Array||ArrayBuffer.isView(t)&&t.constructor.name==="Uint8Array"&&"BYTES_PER_ELEMENT"in t&&t.BYTES_PER_ELEMENT===1}var Ze=t=>t?\`"\${t}" \`:"";function Bn(t,e=""){if(typeof t!="number")throw new TypeError(Ze(e)+"expected number, got "+typeof t);if(!Number.isSafeInteger(t)||t<0)throw new RangeError(Ze(e)+"expected integer >= 0, got "+t);return t}function jt(t,e,f=""){if(ze(t)&&(e===void 0||t.length===e))return t;e!==void 0&&Bn(e,"length");let n=ze(t),r=e!==void 0?\` of length \${e}\`:"",o=n?\`length=\${t.length}\`:\`type=\${typeof t}\`,i=Ze(f)+"expected Uint8Array"+r+", got "+o;throw n?new RangeError(i):new TypeError(i)}function An(...t){for(let e=0;e<t.length;e++)t[e].fill(0)}var On=new Uint8Array(new Uint32Array([287454020]).buffer)[0]===68;function W(t){return t<<24&4278190080|t<<8&16711680|t>>>8&65280|t>>>24&255}function _n(t,e){if(t=jt(t),e=jt(e),t.length!==e.length)return!1;let f=0;for(let n=0;n<t.length;n++)f|=t[n]^e[n];return f===0}function Ve(t,e,f=0){for(let n=f;n<t.length;n++)if(ze(t[n]))throw new TypeError(e?"AAD expected as a single argument":"AAD not supported")}function jf(t){if(!t)return!0;let e=new Error("cannot encrypt() twice with same key + nonce");throw Object.defineProperty(e,"code",{value:"ERR_CIPHER_ENCRYPT_TWICE"}),e}var Rn=(t,e)=>{function f(n,...r){if(jt(n,void 0,"key"),t.nonceLength!==void 0){let h=r[0];jt(h,t.varSizeNonce?void 0:t.nonceLength,"nonce"),r[0]=Tn(h)}let o=t.tagLength,i=t.nonceLength!==void 0?1:0;t.withAAD||Ve(r,!1,i),t.withAAD&&r[i]!==void 0&&jt(r[i],void 0,"AAD");let s=e(n,...r),c=(h,a)=>{if(a!==void 0){if(h!==2)throw new TypeError("cipher output not supported");jt(a,void 0,"output")}},l=!1;return{encrypt(h,a){return l=jf(l),jt(h,void 0,"data"),c(s.encrypt.length,a),s.encrypt(h,a)},decrypt(h,a){if(jt(h,void 0,"data"),o&&h.length<o)throw new Error('"ciphertext" expected length >= tagLength='+o);return c(s.decrypt.length,a),s.decrypt(h,a)}}}return Object.assign(f,t),f};function Tn(t){jt(t);let e=new Uint8Array(t.length);return e.set(t),e}var ie=16,Hf=512,Df=(()=>{let t=new Int32Array(256);for(let e=0;e<256;e++){let f=0;for(let n=0;n<8;n++)e&1<<n&&(f^=3774873600>>>7-n);t[e]=f}return t})(),z=new Int32Array(1024),Z=new Int32Array(1024),V=new Int32Array(1024),$=new Int32Array(1024),D=new Int32Array(4),Ut=new Uint8Array(ie),Vt=(t,e)=>t[e]<<24|t[e+1]<<16|t[e+2]<<8|t[e+3],$t=(t,e)=>t[e+3]<<24|t[e+2]<<16|t[e+1]<<8|t[e],ge=(t,e,f)=>{t[e]=f>>>24,t[e+1]=f>>>16,t[e+2]=f>>>8,t[e+3]=f};function Ff(t,e,f,n,r,o,i,s,c,l){let u=1<<o;for(let h=0;h<r;h++){let a=h*u;t[a]=0,e[a]=0,f[a]=0,n[a]=0;for(let x=u>>>1;x>=1;x>>>=1){let d=a+x;t[d]=i,e[d]=s,f[d]=c,n[d]=l;let w=-(l&1);l=l>>>1|c<<31,c=c>>>1|s<<31,s=s>>>1|i<<31,i=i>>>1^3774873600&w}for(let x=2;x<u;x<<=1){let d=a+x,w=t[d],p=e[d],L=f[d],S=n[d];for(let rt=1;rt<x;rt++){let wt=a+rt,bt=d+rt;t[bt]=w^t[wt],e[bt]=p^e[wt],f[bt]=L^f[wt],n[bt]=S^n[wt]}}}}function se(t,e,f,n,r,o,i,s,c){let l=0,u=0,h=0,a=0;for(let x=3;x>=0;x--){let d=x===3?c:x===2?s:x===1?i:o;if(r){if(x<3){let rt=a;a=h,h=u,u=l^rt<<31^rt<<30^rt<<25,l=rt^rt>>>1^rt>>>2^rt>>>7}let w=d>>>24,p=(d>>>16&255)+256,L=(d>>>8&255)+512,S=(d&255)+768;l^=t[w]^t[p]^t[L]^t[S],u^=e[w]^e[p]^e[L]^e[S],h^=f[w]^f[p]^f[L]^f[S],a^=n[w]^n[p]^n[L]^n[S]}else for(let w=0;w<4;w++){let p=Df[a&255];a=a>>>8|h<<24,h=h>>>8|u<<24,u=u>>>8|l<<24,l=l>>>8^p;let L=d>>>4&15,S=(d&15)+16;l^=t[L]^t[S],u^=e[L]^e[S],h^=f[L]^f[S],a^=n[L]^n[S],d>>>=8}}D[0]=l,D[1]=u,D[2]=h,D[3]=a}function vn(t,e,f){let n=D[0],r=D[1],o=D[2],i=D[3];if(f)for(let s=0;s<e;s+=16){let c=i>>>24^t[s+3],l=((i>>>16^t[s+2])&255)+256,u=((i>>>8^t[s+1])&255)+512,h=((i^t[s])&255)+768,a=z[c]^z[l]^z[u]^z[h],x=Z[c]^Z[l]^Z[u]^Z[h],d=V[c]^V[l]^V[u]^V[h],w=$[c]^$[l]^$[u]^$[h],p=w;w=d,d=x,x=a^p<<31^p<<30^p<<25,a=p^p>>>1^p>>>2^p>>>7,c=o>>>24^t[s+7],l=((o>>>16^t[s+6])&255)+256,u=((o>>>8^t[s+5])&255)+512,h=((o^t[s+4])&255)+768,a^=z[c]^z[l]^z[u]^z[h],x^=Z[c]^Z[l]^Z[u]^Z[h],d^=V[c]^V[l]^V[u]^V[h],w^=$[c]^$[l]^$[u]^$[h],p=w,w=d,d=x,x=a^p<<31^p<<30^p<<25,a=p^p>>>1^p>>>2^p>>>7,c=r>>>24^t[s+11],l=((r>>>16^t[s+10])&255)+256,u=((r>>>8^t[s+9])&255)+512,h=((r^t[s+8])&255)+768,a^=z[c]^z[l]^z[u]^z[h],x^=Z[c]^Z[l]^Z[u]^Z[h],d^=V[c]^V[l]^V[u]^V[h],w^=$[c]^$[l]^$[u]^$[h],p=w,w=d,d=x,x=a^p<<31^p<<30^p<<25,a=p^p>>>1^p>>>2^p>>>7,c=n>>>24^t[s+15],l=((n>>>16^t[s+14])&255)+256,u=((n>>>8^t[s+13])&255)+512,h=((n^t[s+12])&255)+768,n=a^z[c]^z[l]^z[u]^z[h],r=x^Z[c]^Z[l]^Z[u]^Z[h],o=d^V[c]^V[l]^V[u]^V[h],i=w^$[c]^$[l]^$[u]^$[h]}else for(let s=0;s<e;s+=16){let c=i>>>24^t[s+12],l=((i>>>16^t[s+13])&255)+256,u=((i>>>8^t[s+14])&255)+512,h=((i^t[s+15])&255)+768,a=z[c]^z[l]^z[u]^z[h],x=Z[c]^Z[l]^Z[u]^Z[h],d=V[c]^V[l]^V[u]^V[h],w=$[c]^$[l]^$[u]^$[h],p=w;w=d,d=x,x=a^p<<31^p<<30^p<<25,a=p^p>>>1^p>>>2^p>>>7,c=o>>>24^t[s+8],l=((o>>>16^t[s+9])&255)+256,u=((o>>>8^t[s+10])&255)+512,h=((o^t[s+11])&255)+768,a^=z[c]^z[l]^z[u]^z[h],x^=Z[c]^Z[l]^Z[u]^Z[h],d^=V[c]^V[l]^V[u]^V[h],w^=$[c]^$[l]^$[u]^$[h],p=w,w=d,d=x,x=a^p<<31^p<<30^p<<25,a=p^p>>>1^p>>>2^p>>>7,c=r>>>24^t[s+4],l=((r>>>16^t[s+5])&255)+256,u=((r>>>8^t[s+6])&255)+512,h=((r^t[s+7])&255)+768,a^=z[c]^z[l]^z[u]^z[h],x^=Z[c]^Z[l]^Z[u]^Z[h],d^=V[c]^V[l]^V[u]^V[h],w^=$[c]^$[l]^$[u]^$[h],p=w,w=d,d=x,x=a^p<<31^p<<30^p<<25,a=p^p>>>1^p>>>2^p>>>7,c=n>>>24^t[s],l=((n>>>16^t[s+1])&255)+256,u=((n>>>8^t[s+2])&255)+512,h=((n^t[s+3])&255)+768,n=a^z[c]^z[l]^z[u]^z[h],r=x^Z[c]^Z[l]^Z[u]^Z[h],o=d^V[c]^V[l]^V[u]^V[h],i=w^$[c]^$[l]^$[u]^$[h]}D[0]=n,D[1]=r,D[2]=o,D[3]=i}function In(t,e,f,n,r){D[0]=0,D[1]=0,D[2]=0,D[3]=0;let o=r>Hf;return Ff(z,Z,V,$,o?4:2,o?8:4,t,e,f,n),o?1024:32}function Sn(){D[0]=0,D[1]=0,D[2]=0,D[3]=0}function te(t,e,f){let n=e.length,r=n-n%ie;if(r>0)if(t===1024)vn(e,r,f);else for(let o=0;o<r;o+=ie)f?se(z,Z,V,$,!1,D[0]^$t(e,o+12),D[1]^$t(e,o+8),D[2]^$t(e,o+4),D[3]^$t(e,o)):se(z,Z,V,$,!1,D[0]^Vt(e,o),D[1]^Vt(e,o+4),D[2]^Vt(e,o+8),D[3]^Vt(e,o+12));if(r<n){Ut.fill(0),Ut.set(e.subarray(r));try{t===1024?vn(Ut,ie,f):f?se(z,Z,V,$,!1,D[0]^$t(Ut,12),D[1]^$t(Ut,8),D[2]^$t(Ut,4),D[3]^$t(Ut,0)):se(z,Z,V,$,!1,D[0]^Vt(Ut,0),D[1]^Vt(Ut,4),D[2]^Vt(Ut,8),D[3]^Vt(Ut,12))}finally{Ut.fill(0)}}}function we(t,e,f,n,r){se(z,Z,V,$,t===1024,D[0]^e,D[1]^f,D[2]^n,D[3]^r)}function Ln(){return D}function $e(t,e,f,n,r,o,i){ge(t,e,D[0]^f),ge(t,e+4,D[1]^n),ge(t,e+8,D[2]^r),ge(t,e+12,D[3]^o),i&&t.subarray(e,e+ie).reverse()}function Ke(t){D.fill(0),Ut.fill(0),z.fill(0,0,t),Z.fill(0,0,t),V.fill(0,0,t),$.fill(0,0,t)}var Xe=16;var qf=283;function Mf(t){if(![16,24,32].includes(t.length))throw new Error('"aes key" expected Uint8Array of length 16/24/32, got length='+t.length)}function We(t){return t<<1^qf&-(t>>7)}function Un(t,e){let f=0;for(;e>0;e>>=1)f^=t&-(e&1),t=We(t);return f}var Y=(()=>{let t=new Uint8Array(256);for(let f=0,n=1;f<256;f++,n^=We(n))t[f]=n;let e=new Uint8Array(256);e[0]=99;for(let f=0;f<255;f++){let n=t[255-f];n|=n<<8,e[t[f]]=(n^n>>4^n>>5^n>>6^n>>7^99)&255}return An(t),e})();var Cf=t=>t<<24|t>>>8,Pf=t=>t<<8|t>>>24,me=t=>{let e=new Int32Array(256);for(let f=0;f<256;f++){let n=Y[f],r=Un(n,3)<<24|n<<16|n<<8|Un(n,2);for(let o=0;o<t;o++)r=Pf(r);e[f]=r}return e},B=me(0),O=me(1),_=me(2),A=me(3);var zf=(()=>{let t=new Uint8Array(16);for(let e=0,f=1;e<16;e++,f=We(f))t[e]=f;return t})(),m=new Int32Array(60),M=new Int32Array(4),ce=new Int32Array(1024),ee=new Uint8Array(Xe),Ye=new Uint8Array(Xe),ue=(t,e)=>t[e]|t[e+1]<<8|t[e+2]<<16|t[e+3]<<24,le=(t,e,f)=>{t[e]=f,t[e+1]=f>>>8,t[e+2]=f>>>16,t[e+3]=f>>>24},Nn=t=>Y[t&255]|Y[t>>>8&255]<<8|Y[t>>>16&255]<<16|Y[t>>>24]<<24;function kn(t,e){jt(t,void 0,"aes key"),Mf(t);let f=t.length,n=f>>>2,r=f+28;for(let o=0,i=0;o<n;o++,i+=4)e[o]=ue(t,i);for(let o=n;o<r;o++){let i=e[o-1];o%n===0?i=Nn(Cf(i))^zf[o/n-1]:n>6&&(o&7)===4&&(i=Nn(i)),e[o]=e[o-n]^i}return r}function be(t,e,f,n,r){let o=r-4;t^=m[0],e^=m[1],f^=m[2],n^=m[3];let i=0,s=0,c=0,l=0;for(let u=4;u<o-4;u+=8)i=B[t&255]^O[e>>>8&255]^_[f>>>16&255]^A[n>>>24]^m[u],s=B[e&255]^O[f>>>8&255]^_[n>>>16&255]^A[t>>>24]^m[u+1],c=B[f&255]^O[n>>>8&255]^_[t>>>16&255]^A[e>>>24]^m[u+2],l=B[n&255]^O[t>>>8&255]^_[e>>>16&255]^A[f>>>24]^m[u+3],t=B[i&255]^O[s>>>8&255]^_[c>>>16&255]^A[l>>>24]^m[u+4],e=B[s&255]^O[c>>>8&255]^_[l>>>16&255]^A[i>>>24]^m[u+5],f=B[c&255]^O[l>>>8&255]^_[i>>>16&255]^A[s>>>24]^m[u+6],n=B[l&255]^O[i>>>8&255]^_[s>>>16&255]^A[c>>>24]^m[u+7];i=B[t&255]^O[e>>>8&255]^_[f>>>16&255]^A[n>>>24]^m[o-4],s=B[e&255]^O[f>>>8&255]^_[n>>>16&255]^A[t>>>24]^m[o-3],c=B[f&255]^O[n>>>8&255]^_[t>>>16&255]^A[e>>>24]^m[o-2],l=B[n&255]^O[t>>>8&255]^_[e>>>16&255]^A[f>>>24]^m[o-1],M[0]=(Y[i&255]|Y[s>>>8&255]<<8|Y[c>>>16&255]<<16|Y[l>>>24]<<24)^m[o],M[1]=(Y[s&255]|Y[c>>>8&255]<<8|Y[l>>>16&255]<<16|Y[i>>>24]<<24)^m[o+1],M[2]=(Y[c&255]|Y[l>>>8&255]<<8|Y[i>>>16&255]<<16|Y[s>>>24]<<24)^m[o+2],M[3]=(Y[l&255]|Y[i>>>8&255]<<8|Y[s>>>16&255]<<16|Y[c>>>24]<<24)^m[o+3]}function Zf(t,e,f,n,r,o,i,s,c,l,u,h,a){let x=m[a],d=m[a+1],w=m[a+2],p=m[a+3],L=m[a+4],S=m[a+5],rt=m[a+6],wt=m[a+7],bt=m[a+8],vt=m[a+9],yt=m[a+10],Ct=m[a+11],Ot=m[a+12],ht=m[a+13],It=m[a+14],St=m[a+15],kt=m[a+16],X=m[a+17],ct=m[a+18],xt=m[a+19],_t=m[a+20],Bt=m[a+21],pt=m[a+22],Dt=m[a+23],Lt=m[a+24],F=m[a+25],b=m[a+26],R=m[a+27],y=m[a+28],g=m[a+29],E=m[a+30],v=m[a+31],I=m[12],T=m[13],q=m[14],H=m[15],G=m[16],K=m[17],C=m[18],lt=m[19],st=m[20],ot=m[21],U=m[22],Q=m[23],ut=m[24],dt=m[25],At=m[26],Ft=m[27];for(;u<h;u+=4,o++){let mt=t^(s?B[o^i]:A[o^i]),k=e^B[mt&255],j=f^A[mt>>>24],P=n^_[mt>>>16&255],ft=r^O[mt>>>8&255],J=0,tt=0,et=0,nt=0;a>12&&(J=B[k&255]^O[j>>>8&255]^_[P>>>16&255]^A[ft>>>24]^I,tt=B[j&255]^O[P>>>8&255]^_[ft>>>16&255]^A[k>>>24]^T,et=B[P&255]^O[ft>>>8&255]^_[k>>>16&255]^A[j>>>24]^q,nt=B[ft&255]^O[k>>>8&255]^_[j>>>16&255]^A[P>>>24]^H,k=B[J&255]^O[tt>>>8&255]^_[et>>>16&255]^A[nt>>>24]^G,j=B[tt&255]^O[et>>>8&255]^_[nt>>>16&255]^A[J>>>24]^K,P=B[et&255]^O[nt>>>8&255]^_[J>>>16&255]^A[tt>>>24]^C,ft=B[nt&255]^O[J>>>8&255]^_[tt>>>16&255]^A[et>>>24]^lt,a>20&&(J=B[k&255]^O[j>>>8&255]^_[P>>>16&255]^A[ft>>>24]^st,tt=B[j&255]^O[P>>>8&255]^_[ft>>>16&255]^A[k>>>24]^ot,et=B[P&255]^O[ft>>>8&255]^_[k>>>16&255]^A[j>>>24]^U,nt=B[ft&255]^O[k>>>8&255]^_[j>>>16&255]^A[P>>>24]^Q,k=B[J&255]^O[tt>>>8&255]^_[et>>>16&255]^A[nt>>>24]^ut,j=B[tt&255]^O[et>>>8&255]^_[nt>>>16&255]^A[J>>>24]^dt,P=B[et&255]^O[nt>>>8&255]^_[J>>>16&255]^A[tt>>>24]^At,ft=B[nt&255]^O[J>>>8&255]^_[tt>>>16&255]^A[et>>>24]^Ft)),J=B[k&255]^O[j>>>8&255]^_[P>>>16&255]^A[ft>>>24]^x,tt=B[j&255]^O[P>>>8&255]^_[ft>>>16&255]^A[k>>>24]^d,et=B[P&255]^O[ft>>>8&255]^_[k>>>16&255]^A[j>>>24]^w,nt=B[ft&255]^O[k>>>8&255]^_[j>>>16&255]^A[P>>>24]^p,k=B[J&255]^O[tt>>>8&255]^_[et>>>16&255]^A[nt>>>24]^L,j=B[tt&255]^O[et>>>8&255]^_[nt>>>16&255]^A[J>>>24]^S,P=B[et&255]^O[nt>>>8&255]^_[J>>>16&255]^A[tt>>>24]^rt,ft=B[nt&255]^O[J>>>8&255]^_[tt>>>16&255]^A[et>>>24]^wt,J=B[k&255]^O[j>>>8&255]^_[P>>>16&255]^A[ft>>>24]^bt,tt=B[j&255]^O[P>>>8&255]^_[ft>>>16&255]^A[k>>>24]^vt,et=B[P&255]^O[ft>>>8&255]^_[k>>>16&255]^A[j>>>24]^yt,nt=B[ft&255]^O[k>>>8&255]^_[j>>>16&255]^A[P>>>24]^Ct,k=B[J&255]^O[tt>>>8&255]^_[et>>>16&255]^A[nt>>>24]^Ot,j=B[tt&255]^O[et>>>8&255]^_[nt>>>16&255]^A[J>>>24]^ht,P=B[et&255]^O[nt>>>8&255]^_[J>>>16&255]^A[tt>>>24]^It,ft=B[nt&255]^O[J>>>8&255]^_[tt>>>16&255]^A[et>>>24]^St,J=B[k&255]^O[j>>>8&255]^_[P>>>16&255]^A[ft>>>24]^kt,tt=B[j&255]^O[P>>>8&255]^_[ft>>>16&255]^A[k>>>24]^X,et=B[P&255]^O[ft>>>8&255]^_[k>>>16&255]^A[j>>>24]^ct,nt=B[ft&255]^O[k>>>8&255]^_[j>>>16&255]^A[P>>>24]^xt,k=B[J&255]^O[tt>>>8&255]^_[et>>>16&255]^A[nt>>>24]^_t,j=B[tt&255]^O[et>>>8&255]^_[nt>>>16&255]^A[J>>>24]^Bt,P=B[et&255]^O[nt>>>8&255]^_[J>>>16&255]^A[tt>>>24]^pt,ft=B[nt&255]^O[J>>>8&255]^_[tt>>>16&255]^A[et>>>24]^Dt,J=B[k&255]^O[j>>>8&255]^_[P>>>16&255]^A[ft>>>24]^Lt,tt=B[j&255]^O[P>>>8&255]^_[ft>>>16&255]^A[k>>>24]^F,et=B[P&255]^O[ft>>>8&255]^_[k>>>16&255]^A[j>>>24]^b,nt=B[ft&255]^O[k>>>8&255]^_[j>>>16&255]^A[P>>>24]^R,l[u]=c[u]^(Y[J&255]|Y[tt>>>8&255]<<8|Y[et>>>16&255]<<16|Y[nt>>>24]<<24)^y,l[u+1]=c[u+1]^(Y[tt&255]|Y[et>>>8&255]<<8|Y[nt>>>16&255]<<16|Y[J>>>24]<<24)^g,l[u+2]=c[u+2]^(Y[et&255]|Y[nt>>>8&255]<<8|Y[J>>>16&255]<<16|Y[tt>>>24]<<24)^E,l[u+3]=c[u+3]^(Y[nt&255]|Y[J>>>8&255]<<8|Y[tt>>>16&255]<<16|Y[et>>>24]<<24)^v}}function jn(t,e,f,n,r,o,i,s,c,l){let u=(e?n:W(i))>>>0;if(l<=8){for(let X=0;X<l;X+=4)if(e?n=u:i=W(u),be(n,r,o,i,t),c[X]=s[X]^M[0],c[X+1]=s[X+1]^M[1],c[X+2]=s[X+2]^M[2],c[X+3]=s[X+3]^M[3],u=u+1>>>0,!f&&!e&&u===0){let ct=W(o)+1>>>0;if(o=W(ct),ct===0){let xt=W(r)+1>>>0;r=W(xt),xt===0&&(n=W(W(n)+1>>>0))}}e?n=u:i=W(u),M[0]=n,M[1]=r,M[2]=o,M[3]=i;return}let h=m[0],a=m[1],x=m[2],d=m[3],w=m[4],p=m[5],L=m[6],S=m[7],rt=m[8],wt=m[9],bt=m[10],vt=m[11],yt=t-32,Ct=e?h&255:d>>>24,Ot,ht,It,St;if(e){let X=r^a,ct=o^x,xt=i^d;Ot=O[X>>>8&255]^_[ct>>>16&255]^A[xt>>>24]^w,ht=B[X&255]^O[ct>>>8&255]^_[xt>>>16&255]^p,It=B[ct&255]^O[xt>>>8&255]^A[X>>>24]^L,St=B[xt&255]^_[X>>>16&255]^A[ct>>>24]^S}else{let X=n^h,ct=r^a,xt=o^x;Ot=B[X&255]^O[ct>>>8&255]^_[xt>>>16&255]^w,ht=B[ct&255]^O[xt>>>8&255]^A[X>>>24]^p,It=B[xt&255]^_[X>>>16&255]^A[ct>>>24]^L,St=O[X>>>8&255]^_[ct>>>16&255]^A[xt>>>24]^S}let kt=0;for(;kt<l;){let X=u&255,ct=256-X<<2,xt=kt+ct<l?kt+ct:l,_t,Bt,pt;if(e){let g=u^h;_t=ht^A[g>>>24],Bt=It^_[g>>>16&255],pt=St^O[g>>>8&255]}else{let g=W(u)^d;_t=ht^_[g>>>16&255],Bt=It^O[g>>>8&255],pt=St^B[g&255]}let Dt=O[_t>>>8&255]^_[Bt>>>16&255]^A[pt>>>24]^rt,Lt=B[_t&255]^O[Bt>>>8&255]^_[pt>>>16&255]^wt,F=B[Bt&255]^O[pt>>>8&255]^A[_t>>>24]^bt,b=B[pt&255]^_[_t>>>16&255]^A[Bt>>>24]^vt;Zf(Ot,Dt,Lt,F,b,X,Ct,e,s,c,kt,xt,yt);let R=xt-kt>>>2,y=u+R>>>0;if(!f&&!e&&y<u){let g=W(o)+1>>>0;if(o=W(g),g===0){let T=W(r)+1>>>0;r=W(T),T===0&&(n=W(W(n)+1>>>0))}let E=n^h,v=r^a,I=o^x;Ot=B[E&255]^O[v>>>8&255]^_[I>>>16&255]^w,ht=B[v&255]^O[I>>>8&255]^A[E>>>24]^p,It=B[I&255]^_[E>>>16&255]^A[v>>>24]^L,St=O[E>>>8&255]^_[v>>>16&255]^A[I>>>24]^S}u=y,kt=xt}e?n=u:i=W(u),M[0]=n,M[1]=r,M[2]=o,M[3]=i}var Hn=1073741824;function Dn(t,e,f,n,r,o,i,s,c){let l=s.length,u=l-l%Xe;if(u>0)if(On&&((s.byteOffset|c.byteOffset)&3)===0){let h=0;for(;h<u;){let a=u-h>Hn?Hn:u-h,x=a>>>2,d=new Int32Array(s.buffer,s.byteOffset+h,x),w=new Int32Array(c.buffer,c.byteOffset+h,x);jn(t,e,f,n,r,o,i,d,w,x),n=M[0],r=M[1],o=M[2],i=M[3],h+=a}}else try{let h=0;for(;h<u;){let a=u-h>4096?4096:u-h,x=a>>>2;for(let d=0,w=h;d<x;d++,w+=4)ce[d]=ue(s,w);jn(t,e,f,n,r,o,i,ce,ce,x),n=M[0],r=M[1],o=M[2],i=M[3];for(let d=0,w=h;d<x;d++,w+=4)le(c,w,ce[d]);h+=a}}finally{ce.fill(0)}if(u<l){be(n,r,o,i,t);try{le(ee,0,M[0]),le(ee,4,M[1]),le(ee,8,M[2]),le(ee,12,M[3]);for(let h=u,a=0;h<l;h++,a++)c[h]=s[h]^ee[a]}finally{ee.fill(0)}}M[0]=n,M[1]=r,M[2]=o,M[3]=i}function Fn(t,e,f,n){let r=e*8,o=f*8,i=Math.floor(r/4294967296)|0,s=r|0,c=Math.floor(o/4294967296)|0,l=o|0;n?we(t,c,l,i,s):we(t,i,s,c,l)}var qn=Rn({blockSize:16,nonceLength:12,tagLength:16,withAAD:!0,varSizeNonce:!0},function(e,f,n,...r){if(Ve(r,!0),f.length<8)throw new Error("aes/gcm: invalid nonce length");let o=16,i=f.length===12;function s(c,l){let u=n?n.length:0;be(0,0,0,0,c);let h=i?l+u:l+u+f.length,a=In(W(M[0]),W(M[1]),W(M[2]),W(M[3]),h),x,d,w,p;if(i)x=ue(f,0),d=ue(f,4),w=ue(f,8),p=16777216;else{te(a,f,!1);let vt=f.length*8;we(a,0,0,Math.floor(vt/4294967296)|0,vt|0);let yt=Ln();x=W(yt[0]),d=W(yt[1]),w=W(yt[2]),p=W(yt[3]),Sn()}be(x,d,w,p,c);let L=W(M[0]),S=W(M[1]),rt=W(M[2]),wt=W(M[3]),bt=W(W(p)+1>>>0);return{wipeLen:a,aadLen:u,j0:x,j1:d,j2:w,c3:bt,tm0:L,tm1:S,tm2:rt,tm3:wt}}return{encrypt(c){let l=c.length,u=0;try{let h=kn(e,m),a=new Uint8Array(l+o),x=s(h,l);u=x.wipeLen;let d=a.subarray(0,l);return Dn(h,!1,!0,x.j0,x.j1,x.j2,x.c3,c,d),n&&x.aadLen&&te(u,n,!1),l&&te(u,d,!1),Fn(u,x.aadLen,l,!1),$e(a,l,x.tm0,x.tm1,x.tm2,x.tm3,!1),a}finally{m.fill(0),M.fill(0),u&&Ke(u)}},decrypt(c){let l=c.subarray(0,-o),u=c.subarray(-o),h=l.length,a=0;try{let x=kn(e,m),d=s(x,h);if(a=d.wipeLen,n&&d.aadLen&&te(a,n,!1),h&&te(a,l,!1),Fn(a,d.aadLen,h,!1),$e(Ye,0,d.tm0,d.tm1,d.tm2,d.tm3,!1),!_n(Ye,u))throw new Error("aes-gcm: invalid tag");let w=new Uint8Array(h);return Dn(x,!1,!0,d.j0,d.j1,d.j2,d.c3,l,w),w}finally{m.fill(0),M.fill(0),Ye.fill(0),a&&Ke(a)}}}});var Vf=t=>t/2**32|0,$f=t=>t>>>0;function Mn(t,e,f,n){let r=Vf(f),o=$f(f);t.setUint32(e,n?o:r,n),t.setUint32(e+4,n?r:o,n)}function Ee(t){return t instanceof Uint8Array||ArrayBuffer.isView(t)&&t.constructor.name==="Uint8Array"&&"BYTES_PER_ELEMENT"in t&&t.BYTES_PER_ELEMENT===1}var ae=t=>t?\`"\${t}" \`:"";function Rt(t,e=""){if(typeof t!="number")throw new TypeError(ae(e)+"expected number, got "+typeof t);if(!Number.isSafeInteger(t)||t<0)throw new RangeError(ae(e)+"expected integer >= 0, got "+t);return t}function Be(t,e="outputLen"){if(Rt(t,e),t>=2**29)throw new RangeError(ae(e)+"expected fewer than 2^29 bytes");return t}function Pn(t,e=""){if(typeof t!="boolean")throw new TypeError(ae(e)+"expected boolean, got type="+typeof t);return t}function qt(t,e,f=""){if(Ee(t)&&(e===void 0||t.length===e))return t;e!==void 0&&Rt(e,"length");let n=Ee(t),r=e!==void 0?\` of length \${e}\`:"",o=n?\`length=\${t.length}\`:\`type=\${typeof t}\`,i=ae(f)+"expected Uint8Array"+r+", got "+o;throw n?new RangeError(i):new TypeError(i)}function Ae(t){if(typeof t!="function"||typeof t.create!="function")throw new TypeError("expected hash wrapped by utils.createHasher");if(Object.prototype.hasOwnProperty.call(t,"tupleMode")&&t.tupleMode)throw new TypeError("expected a byte-stream hash");if(Rt(t.outputLen),Rt(t.blockLen),t.outputLen<1||t.blockLen<1)throw new Error("hash blockLen / outputLen must be >= 1")}function Gt(t,e=!0){if(e!==!0&&e!==!1)throw new TypeError('"checkFinished" expected boolean, got type='+typeof e);if(t.destroyed)throw new Error("hash was destroyed");if(e&&t.finished)throw new Error("digest() was already called")}function Oe(t,e){qt(t,void 0,"output");let f=e.outputLen;if(!(t.length>=f))throw new RangeError('"output" expected length >= '+f)}function he(...t){for(let e=0;e<t.length;e++)t[e].fill(0)}function Ge(t){return new DataView(t.buffer,t.byteOffset,t.byteLength)}var zn=typeof Uint8Array.from([]).toHex=="function"&&typeof Uint8Array.fromHex=="function",Kf=Array.from({length:256},(t,e)=>e.toString(16).padStart(2,"0"));function _e(t){if(qt(t),zn)return t.toHex();let e=[],f="";for(let n of t)e.push(Kf[n]),e.length===4096&&(f+=e.join(""),e.length=0);return f+e.join("")}function Cn(t){return t>=48&&t<=57?t-48:t>=65&&t<=70?t-55:t>=97&&t<=102?t-87:void 0}function Qe(t){if(typeof t!="string")throw new TypeError("hex string expected, got "+typeof t);if(zn)try{return Uint8Array.fromHex(t)}catch(r){throw r instanceof SyntaxError?new RangeError(r.message):r}let e=t.length,f=e/2;if(e%2)throw new RangeError("hex string expected, got unpadded hex of length "+e);let n=new Uint8Array(f);for(let r=0,o=0;r<f;r++,o+=2){let i=Cn(t.charCodeAt(o)),s=Cn(t.charCodeAt(o+1));if(i===void 0||s===void 0){let c=t[o]+t[o+1];throw new RangeError('hex string expected, got non-hex character "'+c+'" at index '+o)}n[r]=i*16+s}return n}function Zn(...t){let e=0;for(let n=0;n<t.length;n++){let r=t[n];qt(r),e+=r.length}let f=new Uint8Array(e);for(let n=0,r=0;n<t.length;n++){let o=t[n];f.set(o,r),r+=o.length}return f}function Vn(t,e){try{return Be(t.outputLen),t.update(e).digest()}catch(f){throw t.destroy(),f}}function $n(t){let e;try{return e=new Uint8Array(Be(t.outputLen)),t.digestInto(e),e}catch(f){throw e&&he(e),t.destroy(),f}}function Kn(t,e,f,n=!1){let r=Uint8Array.prototype,o=Object.getPrototypeOf,i=ArrayBuffer.isView,s=Object.prototype.hasOwnProperty,c=Object.getOwnPropertyDescriptor(o(r),Symbol.toStringTag).get;return Object.freeze(Object.assign((u,h)=>n&&h!==void 0||!i(u)||o(u)!==r||c.call(u)!=="Uint8Array"||s.call(u,"length")||s.call(u,"buffer")||s.call(u,"byteOffset")||s.call(u,"byteLength")||u.length>e?t(u,h):f(u,u.length),t))}function Yf(t,e,f){let n=e(void 0);return t.outputLen=n.outputLen,t.blockLen=n.blockLen,t.canXOF=n.canXOF,t.create=r=>e(r),f&&Object.assign(t,f),Object.freeze(t)}function Yn(t,e){return Yf((n,r)=>{let o=t(r);try{return o.update(n).digest()}catch(i){throw o.destroy(),i}},t,e)}function Xn(t=32){Rt(t,"bytesLength");let e=typeof globalThis=="object"?globalThis.crypto:null;if(typeof(e==null?void 0:e.getRandomValues)!="function")throw new Error("crypto.getRandomValues must be defined");if(t>65536)throw new RangeError(\`"bytesLength" expected <= 65536, got \${t}\`);return e.getRandomValues(new Uint8Array(t))}var Wn=t=>({oid:Uint8Array.from([6,9,96,134,72,1,101,3,4,2,t])});var Re=class{constructor(e,f,n,r){N(this,"blockLen");N(this,"outputLen");N(this,"canXOF",!1);N(this,"padOffset");N(this,"isLE");N(this,"buffer");N(this,"view");N(this,"finished",!1);N(this,"length",0);N(this,"pos",0);N(this,"destroyed",!1);Rt(e,"blockLen"),Rt(f,"outputLen"),Rt(n,"padOffset"),Pn(r,"isLE"),this.blockLen=e,this.outputLen=f,this.padOffset=n,this.isLE=r,this.buffer=new Uint8Array(e),this.view=Ge(this.buffer)}update(e){Gt(this),qt(e);let{view:f,buffer:n,blockLen:r}=this,o=e.length,i=!1;for(let s=0;s<o;){let c=Math.min(r-this.pos,o-s);if(c===r){if(o-s<2*r&&e.byteLength-s>=r){n.set(o===r?e:e.subarray(s,s+r)),this.process(f,0),n.fill(0),s+=r,i=!0;continue}let l=Ge(e);for(;r<=o-s;s+=r)this.process(l,s);i=!0;continue}n.set(s===0&&c===o?e:e.subarray(s,s+c),this.pos),this.pos+=c,s+=c,this.pos===r&&(this.process(f,0),this.pos=0,i=!0)}return this.length+=e.length,i&&this.roundClean(),this}digestInto(e){Gt(this),Oe(e,this),this.finished=!0;let{buffer:f,view:n,blockLen:r,isLE:o}=this,{pos:i}=this;f[i++]=128,f.fill(0,i),this.padOffset>r-i&&(this.process(n,0),f.fill(0)),Mn(n,r-8,this.length*8,o),this.process(n,0),this.roundClean();let s=this.outputLen,c=s/4,l=this.get();if(s%4||c>l.length)throw new Error("invalid outputLen");for(let u=0,h=0;u<c;u++,h+=4){let a=l[u];o?(e[h]=a,e[h+1]=a>>>8,e[h+2]=a>>>16,e[h+3]=a>>>24):(e[h]=a>>>24,e[h+1]=a>>>16,e[h+2]=a>>>8,e[h+3]=a)}}digest(){let{buffer:e,outputLen:f}=this;this.digestInto(e);let n=e.slice(0,f);return this.destroy(),n}_cloneIntoMeta(e){let{buffer:f,length:n,finished:r,destroyed:o,pos:i}=this;return e.destroyed=o,e.finished=r,e.length=n,e.pos=i,i&&e.buffer.set(f),e}clone(){return this._cloneInto()}};function Je(t,e,f){let n=0;for(let r=2,o=0;o<t.length;r++){let i=2;for(;r%i;)i++;if(i===r){let s=e(r)%1*4294967296|0;t[o++]=s,n=(n<<5)-n+s|0}}if(n!==f)throw new Error("invalid SHA2 constants");return t}var tn=Je(new Uint32Array(8),Math.sqrt,-1516613119);var Gn=Je(new Int32Array(64),Math.cbrt,-366505483),Te=new Int32Array(new ArrayBuffer(64)),en=!1;function Xf(t,e,f){t[e]=f>>>24,t[e+1]=f>>>16,t[e+2]=f>>>8,t[e+3]=f}var Wf=new Int32Array(8);function Qn(t,e){let f=t[0],n=t[1],r=t[2],o=t[3],i=t[4],s=t[5],c=t[6],l=t[7],u=0,h=0;for(let a=0;a<64;a+=2){let x=a&15,d=e[x];if(a>=16){let L=e[x+1&15],S=e[x+14&15];d=(d+((L>>>7|L<<25)^(L>>>18|L<<14)^L>>>3)|0)+(e[x+9&15]+((S>>>17|S<<15)^(S>>>19|S<<13)^S>>>10)|0)|0,e[x]=d}u=((l+Gn[a]|0)+d|0)+(c^i&(s^c))|0,u=u+((i>>>6|i<<26)^(i>>>11|i<<21)^(i>>>25|i<<7))|0,h=((f>>>2|f<<30)^(f>>>13|f<<19)^(f>>>22|f<<10))+(f&n^r&(f^n))|0,l=c,c=s,s=i,i=o+u|0,o=r,r=n,n=f,f=u+h|0;let w=a+1&15,p=e[w];if(a>=16){let L=e[w+1&15],S=e[w+14&15];p=(p+((L>>>7|L<<25)^(L>>>18|L<<14)^L>>>3)|0)+(e[w+9&15]+((S>>>17|S<<15)^(S>>>19|S<<13)^S>>>10)|0)|0,e[w]=p}u=((l+Gn[a+1]|0)+p|0)+(c^i&(s^c))|0,u=u+((i>>>6|i<<26)^(i>>>11|i<<21)^(i>>>25|i<<7))|0,h=((f>>>2|f<<30)^(f>>>13|f<<19)^(f>>>22|f<<10))+(f&n^r&(f^n))|0,l=c,c=s,s=i,i=o+u|0,o=r,r=n,n=f,f=u+h|0}t[0]=f+t[0]|0,t[1]=n+t[1]|0,t[2]=r+t[2]|0,t[3]=o+t[3]|0,t[4]=i+t[4]|0,t[5]=s+t[5]|0,t[6]=c+t[6]|0,t[7]=l+t[7]|0}function Gf(t,e,f,n,r,o){o.set(f);for(let s=0;;s+=64){let c=Math.min(64,Math.max(0,e-s)),l=0;for(;l+4<=c;l+=4){let x=s+l;r[l>>>2]=t[x]<<24|t[x+1]<<16|t[x+2]<<8|t[x+3]}for(let x=l>>>2;x<16;x++)r[x]=0;let u=0,h=24;for(;l<c;l++,h-=8)u|=t[s+l]<<h;e>=s&&c<64&&(r[l>>>2]=u|128<<h);let a=e-s<56;if(a&&(r[15]=e*8),Qn(o,r),a)break}let i=new Uint8Array(n);for(let s=0;s<n;s+=4)Xf(i,s,o[s>>>2]);return i}function Qf(t,e,f,n){let r=!en,o=r?Te:new Int32Array(16),i=r?Wf:new Int32Array(8);r&&(en=!0);try{return Gf(t,e,f,n,o,i)}finally{for(let s=0;s<16;s++)o[s]=0;for(let s=0;s<8;s++)i[s]=0;r&&(en=!1)}}function Jf(t,e){let f=t.outputLen;return Kn(t,119,(n,r)=>Qf(n,r,e,f))}var nn=class extends Re{constructor(f,n){super(64,f,8,!1);N(this,"S");let r=new Int32Array(8);r.set(n),this.S=r}get(){return this.S}_cloneInto(f){return(f||(f=new this.constructor)).S.set(this.S),this._cloneIntoMeta(f)}process(f,n){for(let r=0;r<16;r++,n+=4)Te[r]=f.getInt32(n,!1);Qn(this.S,Te)}roundClean(){for(let f=0;f<16;f++)Te[f]=0}destroy(){this.destroyed=!0,this.buffer.fill(0);for(let f=0;f<8;f++)this.S[f]=0}},fn=class extends nn{constructor(){super(32,tn)}};var ve=Jf(Yn(()=>new fn,Wn(1)),tn);function Se(t,e,f=()=>{}){if(!Array.isArray(t))throw new TypeError(\`"\${e}" expected array, got type=\${typeof t}\`);for(let n=0;n<t.length;n++)f(t[n],\`\${e}[\${n}]\`);return t}var gt=(t,e,f)=>qt(t,e,f),Xt=Rt;function ef(t,e=""){if(typeof t!="string"){let f=e&&\`"\${e}" \`;throw new TypeError(f+"expected string, got type="+typeof t)}return t}function Kt(t,e="object"){if(t===null||typeof t!="object"||Array.isArray(t)||ArrayBuffer.isView(t)||Object.prototype.toString.call(t)!=="[object Object]")throw new TypeError(e==="object"?"expected valid options object":\`"\${e}" expected object, got type=\${typeof t}\`);return t}var Jn=(t,e)=>Object.prototype.hasOwnProperty.call(t,e);function at(t,e){let f=t;if(Jn(f,e))return t[e];if(e in f){for(let n=Object.getPrototypeOf(f);n!==null;n=Object.getPrototypeOf(n))if(Jn(n,e)){if(n===Object.prototype)return;throw new TypeError(\`param "\${String(e)}" is invalid: expected own property\`)}}}function Qt(t,e){if(typeof t!="function")throw new TypeError(\`"\${e}" is invalid: expected function, got \${typeof t}\`);return t}var rn=_e,Pt=(...t)=>Zn(...t),Le=t=>Qe(t),ne=Ee,Ue=t=>Xn(t),Ie=BigInt(0),tf=BigInt(1),tr=t=>t?\`"\${t}" \`:"";function Tt(t,e=""){if(typeof t!="boolean")throw new TypeError(tr(e)+"expected boolean, got type="+typeof t);return t}function Ne(t){if(typeof t=="bigint"){if(!Yt(t))throw new RangeError("positive bigint expected, got "+t)}else Xt(t);return t}function xe(t,e=""){if(typeof t!="number"){let f=e&&\`"\${e}" \`;throw new TypeError(f+"expected number, got type="+typeof t)}if(!Number.isSafeInteger(t)){let f=e&&\`"\${e}" \`;throw new RangeError(f+"expected safe integer, got "+t)}}function de(t){let e=Ne(t).toString(16);return e.length&1?"0"+e:e}function nf(t){if(typeof t!="string")throw new TypeError("hex string expected, got "+typeof t);return t===""?Ie:BigInt("0x"+t)}function Mt(t){return nf(_e(t))}function on(t){return nf(_e(er(qt(t)).reverse()))}function ke(t,e){if(Rt(e),e===0)throw new Error("zero output length is invalid");t=Ne(t);let f=e*2,n=t.toString(16);if(n.length>f)throw new RangeError("number is too large");return Qe(n.padStart(f,"0"))}function sn(t,e){return ke(t,e).reverse()}function er(t){return Uint8Array.from(gt(t))}function Yt(t){return typeof t=="bigint"&&Ie<=t}function cn(t,e,f){return Yt(t)&&Yt(e)&&Yt(f)&&e<=t&&t<f}function ln(t,e,f,n){if(!cn(e,f,n))throw new RangeError("expected valid "+t+": "+f+" <= n < "+n+", got "+e)}function fe(t){if(t<Ie)throw new Error("expected non-negative bigint, got "+t);return t===Ie?0:t.toString(2).length}var pe=t=>(Xt(t,"n"),(tf<<BigInt(t))-tf);function ff(t,e,f){if(Rt(t,"hashLen"),Rt(e,"qByteLen"),typeof f!="function")throw new TypeError("hmacFn must be a function");let n=p=>new Uint8Array(p),r=Uint8Array.of(),o=Uint8Array.of(0),i=Uint8Array.of(1),s=1e3,c=n(t),l=n(t),u=0,h=()=>{c.fill(1),l.fill(0),u=0},a=(...p)=>f(l,Pt(c,...p)),x=(p=r)=>{l=a(o,p),c=a(),p.length!==0&&(l=a(i,p),c=a())},d=()=>{if(u++>=s)throw new Error("drbg: tried max amount of iterations");let p=0,L=[];for(;p<e;){c=a();let S=c.slice();L.push(S),p+=c.length}return Pt(...L)};return(p,L)=>{h(),x(p);let S;for(;(S=L(d()))===void 0;)x();return h(),S}}function Ht(t,e={},f={},n="object"){Kt(t,n),Kt(e,"fields"),Kt(f,"optFields");function r(i,s,c){let l=n==="object"?\`param "\${String(i)}"\`:\`"\${n}.\${String(i)}"\`,u;if(!c&&s==="function")u=t[i];else try{u=at(t,i)}catch(a){throw new TypeError(\`\${l} is invalid: expected own property\`)}if(c&&u===void 0)return;let h=typeof u;if(h!==s||u===null)throw new TypeError(\`\${l} is invalid: expected \${s}, got \${h}\`)}let o=(i,s)=>Object.entries(i).forEach(([c,l])=>r(c,l,s));o(e,!1),o(f,!0)}var Et=BigInt(0),it=BigInt(1),Wt=BigInt(2),cf=BigInt(3),un=BigInt(4),lf=BigInt(5),nr=BigInt(7),uf=BigInt(8),fr=BigInt(9),rr=BigInt(15),af=BigInt(16),or=BigInt("0x10000000000000000");function Nt(t,e){if(e<=Et)throw new Error("mod: expected positive modulus, got "+e);let f=t%e;return f>=Et?f:e+f}function hf(t,e,f){if(f<=it)throw new Error("pow: expected modulus > 1, got "+f);if(typeof e!="bigint")throw new TypeError("invalid exponent: expected bigint, got "+typeof e);if(e<Et)throw new Error("invalid exponent, negatives unsupported");if(e===Et)return it;if(e===it)return t;let n=t%f;if(n<Et&&(n+=f),e<or){let s=it;for(;e>Et;)e&it&&(s=s*n%f),n=n*n%f,e>>=it;return s}let r=[];for(;e>Et;)r.push(Number(e&rr)),e>>=un;let o=new Array(16);o[0]=it,o[1]=n;for(let s=2;s<16;s++)o[s]=o[s-1]*n%f;let i=o[r[r.length-1]];for(let s=r.length-2;s>=0;s--){i=i*i%f,i=i*i%f,i=i*i%f,i=i*i%f;let c=r[s];c!==0&&(i=i*o[c]%f)}return i}function rf(t,e){if(t===Et)throw new Error("invert: expected non-zero number");if(e<=it)throw new Error("invert: expected modulus > 1, got "+e);let f=Nt(t,e),n=e,r=Et,o=it;for(;f!==Et;){let s=n/f,c=n-f*s,l=r-o*s;n=f,f=c,r=o,o=l}if(n!==it)throw new Error("invert: does not exist");return Nt(r,e)}function xf(t,e){if(e<=it)throw new Error("invertCt: expected prime modulus > 1, got "+e);let f=Nt(t,e);if(f===Et)throw new Error("invertCt: expected non-zero number");let n=hf(f,e-Wt,e);if(Nt(f*n,e)!==it)throw new Error("invertCt: does not exist");return n}function an(t,e,f){let n=t;if(!n.eql(n.sqr(e),f))throw new Error("Cannot find square root")}function hn(t,e){if((t&it)===Et)throw new Error(e+": expected odd modulus, got "+t)}function df(t,e){let f=t,n=(f.ORDER+it)/un,r=f.pow(e,n);return an(f,r,e),r}function sr(t,e){let f=t,n=(f.ORDER-lf)/uf,r=f.mul(e,Wt),o=f.pow(r,n),i=f.mul(e,o),s=f.mul(f.mul(i,Wt),o),c=f.mul(i,f.sub(s,f.ONE));return an(f,c,e),c}function ir(t){let e=He(t),f=pf(t),n=f(e,e.neg(e.ONE)),r=f(e,n),o=f(e,e.neg(n)),i=(t+nr)/af;return((s,c)=>{let l=s,u=l.pow(c,i),h=l.mul(u,n),a=l.mul(u,r),x=l.mul(u,o),d=l.eql(l.sqr(h),c),w=l.eql(l.sqr(a),c);u=l.cmov(u,h,d),h=l.cmov(x,a,w);let p=l.eql(l.sqr(h),c),L=l.cmov(u,h,p);return an(l,L,c),L})}function pf(t){if(t<cf)throw new Error("sqrt is not defined for small field");hn(t,"tonelliShanks");let e=t-it,f=0;for(;e%Wt===Et;)e/=Wt,f++;let n=Wt,r=He(t);for(;of(r,n)===1;)if(n++>1e3)throw new Error("Cannot find square root: probably non-prime P");if(f===1)return df;let o=r.pow(n,e),i=(e+it)/Wt;return function(c,l){let u=c;if(u.is0(l))return l;if(of(u,l)!==1)throw new Error("Cannot find square root");let h=f,a=u.mul(u.ONE,o),x=u.pow(l,e),d=u.pow(l,i);for(;!u.eql(x,u.ONE);){if(u.is0(x))throw new Error("Cannot find square root: probably non-prime P");let w=1,p=u.sqr(x);for(;!u.eql(p,u.ONE);)if(w++,p=u.sqr(p),w===h)throw new Error("Cannot find square root");let L=it<<BigInt(h-w-1),S=u.pow(a,L);h=w,a=u.sqr(S),x=u.mul(x,a),d=u.mul(d,S)}return d}}function cr(t){return hn(t,"Fp.sqrt"),t%un===cf?df:t%uf===lf?sr:t%af===fr?ir(t):pf(t)}var lr=["create","isValid","is0","neg","inv","sqrt","sqr","eql","add","sub","mul","pow","div","addN","subN","mulN","sqrN"];function re(t){if(Kt(t,"field"),typeof t.ORDER!="bigint")throw new TypeError('param "ORDER" is invalid: expected bigint, got '+typeof t.ORDER);xe(t.BYTES,"BYTES"),xe(t.BITS,"BITS");for(let e of lr)Qt(t[e],"field."+e);if(t.BYTES<1||t.BITS<1)throw new Error("invalid field: expected BYTES/BITS > 0");if(t.ORDER<=it)throw new Error("invalid field: expected ORDER > 1, got "+t.ORDER);return t}function xn(t,e,f=!1){re(t),Se(e,"nums"),Tt(f,"passZero");let n=t,r=new Array(e.length).fill(f?n.ZERO:void 0),o=e.reduce((s,c,l)=>n.is0(c)?s:(r[l]=s,n.mul(s,c)),n.ONE),i=n.inv(o);return e.reduceRight((s,c,l)=>n.is0(c)?s:(r[l]=n.mul(s,r[l]),n.mul(s,c)),i),r}function of(t,e){re(t);let f=t;hn(f.ORDER,"FpLegendre");let n=(f.ORDER-it)/Wt,r=f.pow(e,n),o=f.eql(r,f.ONE),i=f.eql(r,f.ZERO),s=f.eql(r,f.neg(f.ONE));if(!o&&!i&&!s)throw new Error("invalid Legendre symbol result");return o?1:i?0:-1}function ur(t,e){if(e!==void 0&&Xt(e),t<=Et)throw new Error("invalid n length: expected positive n, got "+t);if(e!==void 0&&e<1)throw new Error("invalid n length: expected positive bit length, got "+e);let f=fe(t);if(e!==void 0&&e<f)throw new Error(\`invalid n length: expected nBitLength (\${e}) >= bitLen(n) (\${f})\`);let n=e!==void 0?e:f,r=Math.ceil(n/8);return{nBitLength:n,nByteLength:r}}var sf=new WeakMap,je=class{constructor(e,f={}){N(this,"ORDER");N(this,"BITS");N(this,"BYTES");N(this,"isLE");N(this,"ZERO",Et);N(this,"ONE",it);N(this,"_lengths");N(this,"_mod");if(e<=it)throw new Error("invalid field: expected ORDER > 1, got "+e);let n;this.isLE=!1,Ht(f,{},{BITS:"number",sqrt:"function",isLE:"boolean",allowedLengths:"object",modFromBytes:"boolean"});let r=at(f,"BITS"),o=at(f,"sqrt"),i=at(f,"isLE"),s=at(f,"allowedLengths"),c=at(f,"modFromBytes");typeof r=="number"&&(n=r),typeof o=="function"&&Object.defineProperty(this,"sqrt",{value:o,enumerable:!0}),typeof i=="boolean"&&(this.isLE=i),s&&(this._lengths=Object.freeze(s.slice())),typeof c=="boolean"&&(this._mod=c);let{nBitLength:l,nByteLength:u}=ur(e,n);if(u>2048)throw new Error("invalid field: expected ORDER of <= 2048 bytes");this.ORDER=e,this.BITS=l,this.BYTES=u,Object.freeze(this)}create(e){return Nt(e,this.ORDER)}isValid(e){if(typeof e!="bigint")throw new TypeError("invalid field element: expected bigint, got "+typeof e);return Et<=e&&e<this.ORDER}is0(e){return e===Et}isValidNot0(e){return!this.is0(e)&&this.isValid(e)}isOdd(e){return(e&it)===it}neg(e){return Nt(-e,this.ORDER)}eql(e,f){return e===f}sqr(e){return Nt(e*e,this.ORDER)}add(e,f){return Nt(e+f,this.ORDER)}sub(e,f){return Nt(e-f,this.ORDER)}mul(e,f){return Nt(e*f,this.ORDER)}pow(e,f){return hf(e,f,this.ORDER)}div(e,f){return Nt(e*rf(f,this.ORDER),this.ORDER)}sqrN(e){return e*e}addN(e,f){return e+f}subN(e,f){return e-f}mulN(e,f){return e*f}inv(e){return rf(e,this.ORDER)}sqrt(e){let f=sf.get(this);return f||sf.set(this,f=cr(this.ORDER)),f(this,e)}toBytes(e){return this.isLE?sn(e,this.BYTES):ke(e,this.BYTES)}fromBytes(e,f=!1){gt(e),Tt(f,"skipValidation");let{_lengths:n,BYTES:r,isLE:o,ORDER:i,_mod:s}=this;if(n){if(e.length<1||!n.includes(e.length)||e.length>r)throw new Error("Field.fromBytes: expected "+n+" bytes, got "+e.length);let l=new Uint8Array(r);l.set(e,o?0:l.length-e.length),e=l}if(e.length!==r)throw new Error("Field.fromBytes: expected "+r+" bytes, got "+e.length);let c=o?on(e):Mt(e);if(s&&(c=Nt(c,i)),!f&&!this.isValid(c))throw new Error("invalid field element: outside of range 0..ORDER");return c}invertBatch(e){return xn(this,e,!0)}cmov(e,f,n){return Tt(n,"condition"),n?f:e}};function He(t,e={}){return Object.freeze(je.prototype),new je(t,e)}function yf(t){if(typeof t!="bigint")throw new Error("field order must be bigint");if(t<=it)throw new Error("field order must be greater than 1");let e=fe(t-it);return Math.ceil(e/8)}function De(t){let e=yf(t);return e+Math.ceil(e/2)}function dn(t,e,f=!1){gt(t),Tt(f,"isLE");let n=t.length,r=yf(e),o=Math.max(De(e),16);if(n<o||n>1024)throw new Error("expected "+o+"-1024 bytes of input, got "+n);let i=f?on(t):Mt(t),s=Nt(i,e-it)+it;return f?sn(s,r):ke(s,r)}var gn=BigInt(0),ye=BigInt(1),ar=BigInt(4),pn=16,gf=128,hr=5,wf=2**31;function oe(t){let e=t;if(typeof e!="function")throw new TypeError('"Point" expected constructor, got type='+typeof t);Qt(e.fromAffine,"Point.fromAffine"),Qt(e.fromBytes,"Point.fromBytes"),Qt(e.fromHex,"Point.fromHex"),Kt(e.BASE,"Point.BASE"),Kt(e.ZERO,"Point.ZERO"),re(e.Fp),re(e.Fn)}function mf(t,e){oe(t),Ef(e,t);let f=xn(t.Fp,e.map(n=>n.Z));return e.map((n,r)=>t.fromAffine(n.toAffine(f[r])))}function xr(t,e,f=1){if(Xt(t,"windowSize"),t<f||t>e)throw new RangeError("invalid window size, expected ["+f+".."+e+"], got W="+t)}function dr(t,e){let f=t*(4*e+128);if(f>wf)throw new RangeError("invalid window size: table would need ~"+Math.ceil(f/2**20)+" MiB, max "+wf/2**20+" MiB")}function wn(t,e){if(t!==void 0){Qt(t,"randomBytes");try{let f=t(e);if(!ne(f)||f.length!==e)return}catch(f){return}return t}}function Ef(t,e){Se(t,"points"),t.forEach((f,n)=>{if(!(f instanceof e))throw new Error("invalid point at index "+n)})}function pr(t,e,f){if(!Array.isArray(t))throw new Error("array of scalars expected");t.forEach((n,r)=>{if(!(f===void 0?e.isValid(n):Yt(n)&&n<f))throw new Error("invalid scalar at index "+r)})}var Bf=new WeakMap;function yn(t){return Bf.get(t)||1}function yr(t,e){let f=t.double(),n=[t];for(let r=1;r<e;r++)n.push(n[r-1].add(f));return n}function gr(t,e){let f=2**e,n=f/2,r=BigInt(f-1),o=[];for(;t>gn;){let i=0;t&ye&&(i=Number(t&r),i>=n&&(i-=f),t-=BigInt(i)),o.push(i),t>>=ye}return o}function wr(t,e,f){let n=2**e,r=n/2,o=BigInt(n-1),i=BigInt(e),s=[];for(let c=0;c<f;c++){let l=Number(t&o);t>>=i,l>r&&(l-=n,t+=ye),s.push(l)}if(t!==gn)throw new Error("invalid wnaf");return s}function br(t,e,f){let n=0;for(let o of f)n=Math.max(n,o.length);let r=t;for(let o=n-1;o>=0;o--){o!==n-1&&(r=r.double());for(let i=0;i<f.length;i++){let s=f[i][o];if(s){let c=e[i][Math.abs(s)-1>>1];r=r.add(s<0?c.negate():c)}}}return r}var Fe=class{constructor(e,f){N(this,"Point");N(this,"BASE");N(this,"ZERO");N(this,"randomBytes");N(this,"wnafPrecomputes",new WeakMap);N(this,"baseCanBeBlinded");N(this,"bits");oe(e),this.randomBytes=wn(f,pn),this.Point=e,this.BASE=e.BASE,this.ZERO=e.ZERO,this.bits=e.Fn.BITS}buildWnafTable(e,f,n){let r=Math.ceil(n/f)+1,o=2**(f-1),i=[],s=e;for(let c=0;c<r;c++){let l=s;for(let u=0;u<o;u++)i.push(l),l=l.add(s);s=i[i.length-1].double()}return{W:f,bits:n,windows:r,comp:i}}wnafCachedCT(e,f){let{W:n,windows:r,comp:o}=e,i=2**(n-1),s=wr(f,n,r),c=this.ZERO,l=this.BASE;for(let u=0;u<r;u++){let h=s[u],a=u*i,x=Math.abs(h)-1,d=o[a];for(let p=1;p<i;p++)d=p===x?o[a+p]:d;let w=d.negate();h===0?l=l.add(o[a]):c=c.add(h<0?w:d)}return{p:c,f:l}}getWnafPrecomputes(e,f,n,r){let o=this.wnafPrecomputes.get(f),i=o==null?void 0:o.find(s=>s.W===e&&s.bits===n);return i||(i=this.buildWnafTable(f,e,n),typeof r=="function"&&(i={...i,comp:r(i.comp)}),o||(o=[],this.wnafPrecomputes.set(f,o)),o.push(i)),i}assertPoint(e){if(!(e instanceof this.Point))throw new TypeError('"point" expected Point instance, got type='+typeof e)}validateMulInput(e,f){if(this.assertPoint(e),!cn(f,ye,this.Point.Fn.ORDER))throw new Error("invalid scalar")}runCT(e,f,n,r){let o=yn(e);return o===1?this.fixedWindowCT(e,f,n):this.wnafCachedCT(this.getWnafPrecomputes(o,e,n,r),f)}mulCT(e,f,n){return this.validateMulInput(e,f),this.runCT(e,f,this.bits,n)}mulCTBlinded(e,f,n){if(this.validateMulInput(e,f),this.randomBytes===void 0)throw new Error("randomBytes is required for scalar blinding");let r=this.Point.Fn.BITS+gf,o=this.randomBytes(pn);if(!ne(o)||o.length!==pn)throw new Error("randomBytes returned invalid byte array");o[0]=o[0]&63|128;let i=f+Mt(o)*this.Point.Fn.ORDER;return this.runCT(e,i,r,n)}fixedWindowCT(e,f,n){let r=hr,o=1<<r,i=pe(r),s=new Array(o);s[0]=this.ZERO;for(let u=1;u<o;u++)s[u]=s[u-1].add(e);let c=Math.ceil(n/r),l=this.ZERO;for(let u=c-1;u>=0;u--){if(u!==c-1)for(let x=0;x<r;x++)l=l.double();let h=Number(f>>BigInt(u*r)&i),a=s[0];for(let x=1;x<o;x++)a=x===h?s[x]:a;l=l.add(a)}return{p:l,f:l}}shouldBlind(e,f){return this.randomBytes===void 0?!1:f===ye?!0:e!==this.BASE?!1:(this.baseCanBeBlinded===void 0&&(this.baseCanBeBlinded=this.mulUnsafe(this.BASE,this.Point.Fn.ORDER).is0()),this.baseCanBeBlinded)}mulSecret(e,f,n,r){return this.shouldBlind(e,n)?this.mulCTBlinded(e,f,r):this.mulCT(e,f,r)}mulUnsafe(e,f,n){if(this.assertPoint(e),!Yt(f))throw new Error("invalid scalar");let r=yn(e);if(r===1||f>=this.Point.Fn.ORDER)return qe(this.Point,[e],[f],!0);let o=this.getWnafPrecomputes(r,e,this.bits,n);return this.wnafCachedCT(o,f).p}setWindowSize(e,f){this.assertPoint(e),xr(f,this.bits);let n=Math.ceil((this.bits+gf)/f)+1;dr(n*2**(f-1),this.Point.Fp.BYTES),Bf.set(e,f),this.wnafPrecomputes.delete(e)}hasWindowSize(e){return yn(e)!==1}};function qe(t,e,f,n=!1){if(oe(t),Ef(e,t),Tt(n,"allowOversized"),pr(f,t.Fn,n?t.Fn.ORDER**ar:void 0),e.length!==f.length)throw new Error("arrays of points and scalars must have equal length");let r=e.map(i=>yr(i,4)),o=f.map(i=>gr(i,4));return br(t.ZERO,r,o)}function bf(t,e,f){if(e){if(e.ORDER!==t)throw new Error("Field.ORDER must match order: Fp == p, Fn == n");return re(e),e}else return He(t,{isLE:f})}function Af(t,e,f={},n){if(t!=="weierstrass"&&t!=="edwards")throw new Error('expected curve type "weierstrass" or "edwards"');if(n===void 0&&(n=t==="edwards"),!e||typeof e!="object")throw new Error(\`expected valid \${t} CURVE object\`);Ht(f);let r=t==="weierstrass"?"b":"d",o={};for(let c of["p","n","h","Gx","Gy","a",r]){let l=at(e,c);l!==void 0&&(o[c]=l)}for(let c of["p","n","h"]){let l=o[c];if(!(Yt(l)&&l!==gn))throw new Error(\`CURVE.\${c} must be positive bigint\`)}let i=bf(o.p,at(f,"Fp"),n),s=bf(o.n,at(f,"Fn"),n);for(let c of["Gx","Gy","a",r])if(!i.isValid(o[c]))throw new Error(\`CURVE.\${c} must be valid field element of CURVE.Fp\`);return e=Object.freeze({...e,...o}),{CURVE:e,Fp:i,Fn:s}}function Of(t,e){return function(n){let r=t(n);return{secretKey:r,publicKey:e(r)}}}var Me=class{constructor(e,f){N(this,"oHash");N(this,"iHash");N(this,"blockLen");N(this,"outputLen");N(this,"canXOF",!1);N(this,"finished",!1);N(this,"destroyed",!1);if(Ae(e),qt(f,void 0,"key"),this.iHash=e.create(),typeof this.iHash.update!="function")throw new Error("expected Hash instance");this.blockLen=this.iHash.blockLen,this.outputLen=this.iHash.outputLen;let n=this.blockLen,r=new Uint8Array(n),o,i;try{if(f.length>n){let s=e.create();try{o=new Uint8Array(Be(s.outputLen)),s.update(f).digestInto(o)}finally{s.destroy()}}r.set(o!=null?o:f);for(let s=0;s<r.length;s++)r[s]^=54;this.iHash.update(r),this.oHash=i=e.create();for(let s=0;s<r.length;s++)r[s]^=106;i.update(r)}catch(s){throw this.iHash.destroy(),i==null||i.destroy(),s}finally{he(r),o&&he(o)}}update(e){return Gt(this),this.iHash.update(e),this}digestInto(e){Gt(this),Oe(e,this),this.finished=!0;let f=e.subarray(0,this.outputLen);this.iHash.digestInto(f),this.oHash.update(f),this.oHash.digestInto(f),this.destroy()}digest(){return Gt(this),$n(this)}_cloneInto(e){let f=e;e||(e=Object.create(Object.getPrototypeOf(this),{}));let{oHash:n,iHash:r,finished:o,destroyed:i,blockLen:s,outputLen:c,canXOF:l}=this;return e=e,e.finished=o,e.destroyed=i,e.blockLen=s,e.outputLen=c,e.canXOF=l,e.oHash=n._cloneInto(f==null?void 0:f.oHash),e.iHash=r._cloneInto(f==null?void 0:f.iHash),e}clone(){return this._cloneInto()}destroy(){this.destroyed=!0,this.oHash.destroy(),this.iHash.destroy()}},_f=(()=>{let t=((e,f,n)=>Vn(new Me(e,f),n));return t.create=(e,f)=>new Me(e,f),t})();var mr=BigInt(0),bn=class extends Error{constructor(e=""){super(e)}},zt={Err:bn,_tlv:{encode:(t,e)=>{let{Err:f}=zt;if(xe(t,"tag"),t<0||t>255)throw new f("tlv.encode: wrong tag");if(ef(e,"data"),e.length&1)throw new f("tlv.encode: unpadded data");let n=e.length/2,r=de(n);if(r.length/2&128)throw new f("tlv.encode: long form length too big");let o=n>127?de(r.length/2|128):"";return de(t)+o+r+e},decode(t,e){let{Err:f}=zt;e=gt(e,void 0,"DER data");let n=0;if(t<0||t>255)throw new f("tlv.decode: wrong tag");if(e.length<2||e[n++]!==t)throw new f("tlv.decode: wrong tlv");let r=e[n++],o=!!(r&128),i=0;if(!o)i=r;else{let c=r&127;if(!c)throw new f("tlv.decode(long): indefinite length not supported");if(c>4)throw new f("tlv.decode(long): byte length is too big");let l=e.subarray(n,n+c);if(l.length!==c)throw new f("tlv.decode: length bytes not complete");if(l[0]===0)throw new f("tlv.decode(long): zero leftmost byte");for(let u of l)i=i<<8|u;if(n+=c,i<128)throw new f("tlv.decode(long): not minimal encoding")}let s=e.subarray(n,n+i);if(s.length!==i)throw new f("tlv.decode: wrong value length");return{v:s,l:e.subarray(n+i)}}},_int:{encode(t){let{Err:e}=zt;if(Ne(t),t<mr)throw new e("integer: negative integers are not allowed");let f=de(t);if(Number.parseInt(f[0],16)&8&&(f="00"+f),f.length&1)throw new e("unexpected DER parsing assertion: unpadded hex");return f},decode(t){let{Err:e}=zt;if(t.length<1)throw new e("invalid signature integer: empty");if(t[0]&128)throw new e("invalid signature integer: negative");if(t.length>1&&t[0]===0&&!(t[1]&128))throw new e("invalid signature integer: unnecessary leading zero");return Mt(t)}},toSig(t,e){let{Err:f,_int:n,_tlv:r}=zt;if(e!==void 0&&(Xt(e,"maxScalarBytes"),e<1))throw new f("invalid signature: maxScalarBytes must be positive");let o=gt(t,void 0,"signature"),{v:i,l:s}=r.decode(48,o);if(s.length)throw new f("invalid signature: left bytes after parsing");let{v:c,l}=r.decode(2,i),{v:u,l:h}=r.decode(2,l);if(h.length)throw new f("invalid signature: left bytes after parsing");if(e!==void 0&&(c.length>e||u.length>e))throw new f("invalid signature: integer too large");return{r:n.decode(c),s:n.decode(u)}},hexFromSig(t){let{_tlv:e,_int:f}=zt;Ht(t,{r:"bigint",s:"bigint"},{},"sig");let n=e.encode(2,f.encode(t.r)),r=e.encode(2,f.encode(t.s)),o=n+r;return e.encode(48,o)}},Ce=(Object.freeze(zt._tlv),Object.freeze(zt._int),Object.freeze(zt));var Rf=(t,e)=>(t+(t>=0?e:-e)/Tf)/e;function Er(t,e,f){ln("scalar",t,Zt,f);let[[n,r],[o,i]]=e,s=Rf(i*t,f),c=Rf(-r*t,f),l=t-s*n-c*o,u=-s*r-c*i,h=l<Zt,a=u<Zt;h&&(l=-l),a&&(u=-u);let x=pe(Math.ceil(fe(f)/2))+Jt;if(l<Zt||l>=x||u<Zt||u>=x)throw new Error("splitScalar (endomorphism): failed for k");return{k1neg:h,k1:l,k2neg:a,k2:u}}function En(t){if(typeof t!="string")throw new TypeError("Signature format must be a string, got type="+typeof t);if(!["compact","recovered","der"].includes(t))throw new RangeError('Signature format must be "compact", "recovered", or "der"');return t}function mn(t,e){Ht(t);let f={};for(let n of Object.keys(e)){let r=at(t,n);f[n]=r===void 0?e[n]:r}return Tt(f.lowS,"lowS"),Tt(f.prehash,"prehash"),f.format!==void 0&&En(f.format),f}var Zt=BigInt(0),Jt=BigInt(1),Tf=BigInt(2),Pe=BigInt(3),Br=BigInt(4);function vf(t,e={}){var F;let f=Af("weierstrass",t,e),n=f.Fp,r=f.Fn,o=f.CURVE,{h:i,n:s}=o;Ht(e,{},{allowInfinityPoint:"boolean",clearCofactor:"function",isTorsionFree:"function",fromBytes:"function",toBytes:"function",endo:"object",randomBytes:"function"});let c=at(e,"endo"),l=at(e,"allowInfinityPoint"),u=at(e,"clearCofactor"),h=at(e,"isTorsionFree"),a=at(e,"fromBytes"),x=at(e,"toBytes"),d=(F=at(e,"randomBytes"))!=null?F:Ue,w;if(c){let R=at(c,"beta"),y=at(c,"basises");if(!n.is0(o.a)||typeof R!="bigint"||!Array.isArray(y))throw new Error('invalid endo: expected "beta": bigint and "basises": array');w={beta:R,basises:y.map(g=>[...g])}}let p=Sf(n,r);function L(){if(!n.isOdd)throw new Error("compression is not supported: Field does not have .isOdd()")}function S(R,y,g){if(y.is0()){if(!l)throw new RangeError("bad point: ZERO");return Uint8Array.of(0)}let{x:E,y:v}=y.toAffine(),I=n.toBytes(E);if(Tt(g,"isCompressed"),g){L();let T=!n.isOdd(v);return Pt(If(T),I)}else return Pt(Uint8Array.of(4),I,n.toBytes(v))}function rt(R){gt(R,void 0,"Point");let{publicKey:y,publicKeyUncompressed:g}=p,E=R.length,v=R[0],I=R.subarray(1);if(l&&E===1&&v===0)return{x:n.ZERO,y:n.ZERO};if(E===y&&(v===2||v===3)){let T=n.fromBytes(I);if(!n.isValid(T))throw new RangeError("bad point: is not on curve, wrong x");let q=ht(T),H;try{H=n.sqrt(q)}catch(C){let lt=C instanceof Error?": "+C.message:"";throw new RangeError("bad point: is not on curve, sqrt error"+lt)}if(n.is0(H))throw new RangeError("bad point: y=0");L();let G=n.isOdd(H);return(v&1)===1!==G&&(H=n.neg(H)),{x:T,y:H}}else if(E===g&&v===4){let T=n.BYTES,q=n.fromBytes(I.subarray(0,T)),H=n.fromBytes(I.subarray(T,T*2));if(!It(q,H))throw new RangeError("bad point: is not on curve");if(n.is0(H))throw new RangeError("bad point: y=0");return{x:q,y:H}}else throw new RangeError(\`bad point: got length \${E}, expected compressed=\${y} or uncompressed=\${g}\`)}let wt=x===void 0?S:x,bt=a===void 0?rt:a,vt=n.mul(o.b,Pe),yt=n.is0(o.a)?R=>n.ZERO:R=>n.mul(o.a,R),Ct=n.eql(o.a,n.neg(n.mul(n.ONE,Pe))),Ot=o.b;function ht(R){let y=n.sqr(R),g=n.mul(y,R);return n.add(n.add(g,n.mul(R,o.a)),o.b)}function It(R,y){let g=n.sqr(y),E=ht(R);return n.eql(g,E)}if(!It(o.Gx,o.Gy))throw new Error("bad curve params: generator point");let St=n.mul(n.pow(o.a,Pe),Br),kt=n.mul(n.sqr(o.b),BigInt(27));if(n.is0(n.add(St,kt)))throw new Error("bad curve params: a or b");function X(R,y,g=!1){if(!n.isValid(y)||g&&n.is0(y))throw new RangeError(\`bad point coordinate \${R}\`);return typeof y=="object"&&y!==null?n.create(y):y}function ct(R){if(!(R instanceof pt))throw new Error("Weierstrass Point expected")}function xt(R){if(!w||!w.basises)throw new Error("no endo");return Er(R,w.basises,r.ORDER)}function _t(R,y,g,E){if(!r.isValid(E))throw new RangeError("invalid scalar: out of range");if(w){let{k1neg:v,k1:I,k2neg:T,k2:q}=xt(E),H=new pt(n.mul(g.X,w.beta),g.Y,g.Z);R.push(v?g.negate():g,T?H.negate():H),y.push(I,q)}else R.push(g),y.push(E)}let Bt=new WeakSet,b=class b{constructor(y,g,E){N(this,"X");N(this,"Y");N(this,"Z");this.X=X("x",y),this.Y=X("y",g,!0),this.Z=X("z",E),Object.freeze(this)}static CURVE(){return o}static fromAffine(y){let{x:g,y:E}=y||{};if(!y||!n.isValid(g)||!n.isValid(E))throw new Error("invalid affine point");if(y instanceof b)throw new Error("projective point not allowed");return n.is0(g)&&n.is0(E)?b.ZERO:new b(g,E,n.ONE)}static fromBytes(y){let g=b.fromAffine(bt(gt(y,void 0,"point")));return g.assertValidity(),g}static fromHex(y){return b.fromBytes(Le(y))}get x(){return this.toAffine().x}get y(){return this.toAffine().y}precompute(y=6,g=!0){return Tt(g,"isLazy"),Lt.setWindowSize(this,y),g||this.multiply(Pe),this}assertValidity(){let y=this;if(y.is0()){if(l&&n.is0(y.X)&&n.is0(y.Z))return;throw new RangeError("bad point: ZERO")}if(Bt.has(y))return;let{X:g,Y:E,Z:v}=y,I=n.sqr(v),T=n.mul(n.sqr(E),v),q=n.mul(n.sqr(g),g),H=n.add(n.add(q,yt(n.mul(g,I))),n.mul(o.b,n.mul(I,v)));if(!n.eql(T,H))throw new RangeError("bad point: equation left != right");if(!y.isTorsionFree())throw new RangeError("bad point: not in prime-order subgroup");Bt.add(y)}hasEvenY(){let{y}=this.toAffine();if(!n.isOdd)throw new Error("Field doesn't support isOdd");return!n.isOdd(y)}equals(y){ct(y);let{X:g,Y:E,Z:v}=this,{X:I,Y:T,Z:q}=y,H=n.eql(n.mul(g,q),n.mul(I,v)),G=n.eql(n.mul(E,q),n.mul(T,v));return H&&G}negate(){return new b(this.X,n.neg(this.Y),this.Z)}double(){let{X:y,Y:g,Z:E}=this;if(Ct){let C=n.sqr(y),lt=n.sqr(g),st=n.sqr(E),ot=n.mul(y,g);ot=n.addN(ot,ot);let U=n.mul(y,E);U=n.addN(U,U);let Q=n.mul(Ot,st);Q=n.subN(Q,U);let ut=n.addN(Q,Q);return Q=n.addN(ut,Q),ut=n.subN(lt,Q),Q=n.addN(lt,Q),Q=n.mul(ut,Q),ut=n.mul(ut,ot),ot=n.addN(st,st),st=n.addN(st,ot),U=n.mul(Ot,U),U=n.subN(U,st),U=n.subN(U,C),ot=n.addN(U,U),U=n.addN(U,ot),ot=n.addN(C,C),C=n.addN(ot,C),C=n.subN(C,st),C=n.mul(C,U),Q=n.add(Q,C),C=n.mul(g,E),C=n.addN(C,C),U=n.mul(C,U),ut=n.sub(ut,U),U=n.mul(C,lt),U=n.add(U,U),U=n.add(U,U),new b(ut,Q,U)}let v=n.ZERO,I=n.ZERO,T=n.ZERO,q=n.mul(y,y),H=n.mul(g,g),G=n.mul(E,E),K=n.mul(y,g);return K=n.add(K,K),T=n.mul(y,E),T=n.add(T,T),v=yt(T),I=n.mul(vt,G),I=n.add(v,I),v=n.sub(H,I),I=n.add(H,I),I=n.mul(v,I),v=n.mul(K,v),T=n.mul(vt,T),G=yt(G),K=n.sub(q,G),K=yt(K),K=n.add(K,T),T=n.add(q,q),q=n.add(T,q),q=n.add(q,G),q=n.mul(q,K),I=n.add(I,q),G=n.mul(g,E),G=n.add(G,G),q=n.mul(G,K),v=n.sub(v,q),T=n.mul(G,H),T=n.add(T,T),T=n.add(T,T),new b(v,I,T)}add(y){ct(y);let{X:g,Y:E,Z:v}=this,{X:I,Y:T,Z:q}=y;if(Ct){let ut=n.mul(g,I),dt=n.mul(E,T),At=n.mul(v,q),Ft=n.addN(g,E),mt=n.addN(I,T);Ft=n.mul(Ft,mt),mt=n.addN(ut,dt),Ft=n.subN(Ft,mt),mt=n.addN(E,v);let k=n.addN(T,q);mt=n.mul(mt,k),k=n.addN(dt,At),mt=n.subN(mt,k),k=n.addN(g,v);let j=n.addN(I,q);k=n.mul(k,j),j=n.addN(ut,At),j=n.subN(k,j);let P=n.mul(Ot,At);return k=n.subN(j,P),P=n.addN(k,k),k=n.addN(k,P),P=n.subN(dt,k),k=n.addN(dt,k),j=n.mul(Ot,j),dt=n.addN(At,At),At=n.addN(dt,At),j=n.subN(j,At),j=n.subN(j,ut),dt=n.addN(j,j),j=n.addN(dt,j),dt=n.addN(ut,ut),ut=n.addN(dt,ut),ut=n.subN(ut,At),dt=n.mul(mt,j),At=n.mul(ut,j),j=n.mul(k,P),j=n.add(j,At),k=n.mul(Ft,k),k=n.sub(k,dt),P=n.mul(mt,P),dt=n.mul(Ft,ut),P=n.add(P,dt),new b(k,j,P)}let H=n.ZERO,G=n.ZERO,K=n.ZERO,C=n.mul(g,I),lt=n.mul(E,T),st=n.mul(v,q),ot=n.add(g,E),U=n.add(I,T);ot=n.mul(ot,U),U=n.add(C,lt),ot=n.sub(ot,U),U=n.add(g,v);let Q=n.add(I,q);return U=n.mul(U,Q),Q=n.add(C,st),U=n.sub(U,Q),Q=n.add(E,v),H=n.add(T,q),Q=n.mul(Q,H),H=n.add(lt,st),Q=n.sub(Q,H),K=yt(U),H=n.mul(vt,st),K=n.add(H,K),H=n.sub(lt,K),K=n.add(lt,K),G=n.mul(H,K),lt=n.add(C,C),lt=n.add(lt,C),st=yt(st),U=n.mul(vt,U),lt=n.add(lt,st),st=n.sub(C,st),st=yt(st),U=n.add(U,st),C=n.mul(lt,U),G=n.add(G,C),C=n.mul(Q,U),H=n.mul(ot,H),H=n.sub(H,C),C=n.mul(ot,lt),K=n.mul(Q,K),K=n.add(K,C),new b(H,G,K)}subtract(y){return ct(y),this.add(y.negate())}is0(){return this.equals(b.ZERO)}multiply(y){if(!r.isValidNot0(y))throw new RangeError("invalid scalar: out of range");let{p:g,f:E}=Lt.mulSecret(this,y,i,Dt);return Dt([g,E])[0]}multiplyUnsafe(y){let g=this,E=y;if(!r.isValid(E))throw new RangeError("invalid scalar: out of range");if(E===Zt||g.is0())return b.ZERO;if(E===Jt)return g;if(Lt.hasWindowSize(this))return Lt.mulUnsafe(g,E,Dt);let v=[],I=[];return _t(v,I,g,E),qe(b,v,I)}mulAddUnsafe(y,g,E){ct(g);let v=[],I=[];return _t(v,I,this,y),_t(v,I,g,E),qe(b,v,I)}toAffine(y){let g=this,E=y;if(E!=null&&!n.isValid(E))throw new RangeError('"invertedZ" expected valid field element');let{X:v,Y:I,Z:T}=g;if(n.eql(T,n.ONE))return{x:v,y:I};let q=g.is0();E==null&&(E=q?n.ONE:n.inv(T));let H=n.mul(v,E),G=n.mul(I,E),K=n.mul(T,E);if(q)return{x:n.ZERO,y:n.ZERO};if(!n.eql(K,n.ONE))throw new Error("invZ was invalid");return{x:H,y:G}}isTorsionFree(){return i===Jt?!0:h?h(b,this):Lt.mulUnsafe(this,s).is0()}clearCofactor(){return i===Jt?this:u?u(b,this):i<r.ORDER?this.multiplyUnsafe(i):Lt.mulUnsafe(this,i,Dt)}isSmallOrder(){return i===Jt?this.is0():this.clearCofactor().is0()}toBytes(y=!0){return Tt(y,"isCompressed"),this.assertValidity(),wt(b,this,y)}toHex(y=!0){return rn(this.toBytes(y))}toString(){return\`<Point \${this.is0()?"ZERO":this.toHex()}>\`}};N(b,"BASE",new b(o.Gx,o.Gy,n.ONE)),N(b,"ZERO",new b(n.ZERO,n.ONE,n.ZERO)),N(b,"Fp",n),N(b,"Fn",r);let pt=b,Dt=R=>mf(pt,R),Lt=new Fe(pt,d);return Lt.bits>=6&&pt.BASE.precompute(6),Object.freeze(pt.prototype),Object.freeze(pt),pt}function If(t){return Uint8Array.of(t?2:3)}function Sf(t,e){return{secretKey:e.BYTES,publicKey:1+t.BYTES,publicKeyUncompressed:1+2*t.BYTES,publicKeyHasPrefix:!0,signature:2*e.BYTES}}function Ar(t,e={}){var x;oe(t),Ht(e,{},{randomBytes:"function"});let{Fn:f}=t,n=(x=at(e,"randomBytes"))!=null?x:Ue,r=Object.assign(Sf(t.Fp,f),{seed:Math.max(De(f.ORDER),16)});function o(d){try{let w=f.fromBytes(d);return f.isValidNot0(w)}catch(w){return!1}}function i(d,w){let{publicKey:p,publicKeyUncompressed:L}=r;w!==void 0&&Tt(w,"isCompressed");try{let S=d.length;return w===!0&&S!==p||w===!1&&S!==L?!1:!t.fromBytes(d).is0()}catch(S){return!1}}function s(d){return d=d===void 0?n(r.seed):d,dn(gt(d,r.seed,"seed"),f.ORDER)}function c(d,w=!0){return t.BASE.multiply(f.fromBytes(d)).toBytes(w)}function l(d){let{secretKey:w,publicKey:p,publicKeyUncompressed:L}=r,S=f._lengths;if(!ne(d))return;let rt=gt(d,void 0,"key").length,wt=rt===p||rt===L,bt=rt===w||!!(S!=null&&S.includes(rt));if(!(wt&&bt))return wt}function u(d,w,p=!0){if(l(d)===!0)throw new Error("first arg must be private key");if(l(w)===!1)throw new Error("second arg must be public key");let L=f.fromBytes(d),S=t.fromBytes(w);if(S.is0())throw new Error("invalid public key: point at infinity");return S.multiply(L).toBytes(p)}let h={isValidSecretKey:o,isValidPublicKey:i,randomSecretKey:s},a=Of(s,c);return Object.freeze(h),Object.freeze(r),Object.freeze({getPublicKey:c,getSharedSecret:u,keygen:a,Point:t,utils:h,lengths:r})}function Lf(t,e,f={}){oe(t);let n=e;Ae(n),Ht(f,{},{hmac:"function",lowS:"boolean",randomBytes:"function",bits2int:"function",bits2int_modN:"function"});let r=Object.create(null);for(let F of["hmac","lowS","randomBytes","bits2int","bits2int_modN"]){let b=at(f,F);b!==void 0&&(r[F]=b)}let o=r.randomBytes===void 0?Ue:r.randomBytes,i=r.hmac===void 0?(F,b)=>_f(n,F,b):r.hmac,{Fp:s,Fn:c}=t,{ORDER:l,BITS:u}=c,h=De(l),a=wn(o,h),{keygen:x,getPublicKey:d,getSharedSecret:w,utils:p,lengths:L}=Ar(t,r),S={prehash:!0,lowS:typeof r.lowS=="boolean"?r.lowS:!0,format:"compact",extraEntropy:!1},rt=l*Tf+Jt<s.ORDER;function wt(F){let b=l>>Jt;return F>b}function bt(F,b){if(!c.isValidNot0(b))throw new Error(\`invalid signature \${F}: out of range 1..Point.Fn.ORDER\`);return b}function vt(){if(!s.isOdd)throw new Error("Field doesn't support isOdd")}function yt(F,b,R){return vt(),(F===R?0:2)|Number(s.isOdd(b))}function Ct(){if(rt)throw new Error('"recovered" sig type is not supported for cofactor >2 curves')}function Ot(F,b){En(b);let R=L.signature,y=b==="compact"?R:b==="recovered"?R+1:void 0;return gt(F,y)}class ht{constructor(b,R,y){N(this,"r");N(this,"s");N(this,"recovery");if(this.r=bt("r",b),this.s=bt("s",R),y!=null){if(Ct(),![0,1,2,3].includes(y))throw new Error("invalid recovery id");this.recovery=y}Object.freeze(this)}static fromBytes(b,R=S.format){Ot(b,R);let y;if(R==="der"){if(b.length>2*c.BYTES+16)throw new Ce.Err("invalid signature: DER signature too long");let{r:I,s:T}=Ce.toSig(gt(b),c.BYTES+1);return new ht(I,T)}R==="recovered"&&(y=b[0],R="compact",b=b.subarray(1));let g=L.signature/2,E=b.subarray(0,g),v=b.subarray(g,g*2);return new ht(c.fromBytes(E),c.fromBytes(v),y)}static fromHex(b,R){return this.fromBytes(Le(b),R)}assertRecovery(){let{recovery:b}=this;if(b==null)throw new Error("invalid recovery id: must be present");return b}addRecoveryBit(b){return new ht(this.r,this.s,b)}recoverPublicKey(b){let{r:R,s:y}=this,g=this.assertRecovery(),E=g===2||g===3?R+l:R;if(!s.isValid(E))throw new Error("invalid recovery id: sig.r+curve.n != R.x");let v=s.toBytes(E),I=t.fromBytes(Pt(If((g&1)===0),v)),T=c.inv(E),q=St(gt(b,void 0,"msgHash")),H=c.create(-q*T),G=c.create(y*T),K=t.BASE.mulAddUnsafe(H,I,G);if(K.is0())throw new Error("invalid recovery: point at infinify");return K.assertValidity(),K}hasHighS(){return wt(this.s)}toBytes(b=S.format){if(En(b),b==="der")return Le(Ce.hexFromSig(this));let{r:R,s:y}=this,g=c.toBytes(R),E=c.toBytes(y);return b==="recovered"?(Ct(),Pt(Uint8Array.of(this.assertRecovery()),g,E)):Pt(g,E)}toHex(b){return rn(this.toBytes(b))}}Object.freeze(ht.prototype),Object.freeze(ht);let It=r.bits2int===void 0?function(b){if(b.length>8192)throw new Error("input is too large");let R=Mt(b),y=b.length*8-u;return y>0?R>>BigInt(y):R}:r.bits2int,St=r.bits2int_modN===void 0?function(b){return c.create(It(b))}:r.bits2int_modN,kt=pe(u);function X(F){return ln("num < 2^"+u,F,Zt,kt),c.toBytes(F)}function ct(F,b){return gt(F,void 0,"message"),b?gt(n(F),void 0,"prehashed message"):F}function xt(F,b,R){let{lowS:y,prehash:g,extraEntropy:E,format:v}=mn(R,S);F=ct(F,g);let I=St(F),T=c.fromBytes(b);if(!c.isValidNot0(T))throw new Error("invalid private key");let q=[X(T),X(I)];if(E!==!1){let C=E===!0?o(L.secretKey):E;q.push(gt(C,void 0,"extraEntropy"))}let H=Pt(...q),G=I;function K(C){let lt=It(C);if(!c.isValidNot0(lt))return;let st=t.BASE.multiply(lt).toAffine(),ot=c.create(st.x);if(ot===Zt)return;let U;if(a!==void 0){let dt=Mt(dn(a(h),l)),At=c.inv(c.mul(dt,lt)),Ft=c.mul(dt,G),mt=c.mul(dt,T);U=c.create(At*c.create(Ft+mt*ot))}else{let dt=xf(lt,l);U=c.create(dt*c.create(G+ot*T))}if(U===Zt)return;let Q=yt(st.x,st.y,ot),ut=U;return y&&wt(U)&&(ut=c.neg(U),Q^=1),new ht(ot,ut,rt?void 0:Q)}return{seed:H,k2sig:K,format:v}}function _t(F,b,R={}){let{seed:y,k2sig:g,format:E}=xt(F,b,R);return ff(n.outputLen,c.BYTES,i)(y,g).toBytes(E)}let Bt;function pt(){if(Bt!==void 0)return Bt;let F=[],b=[[t.BASE,!0],[t.BASE,!1],[t.ZERO,!0]];for(let[R,y]of b)try{let g=R.toBytes(y).length;F.includes(g)||F.push(g)}catch(g){}return Bt=F}function Dt(F,b,R,y={}){let{lowS:g,prehash:E,format:v}=mn(y,S);R=gt(R,void 0,"publicKey");let I=pt();if(!I.includes(R.length))throw new RangeError(\`"publicKey" expected Uint8Array of length \${I.join(" or ")}, got length=\${R.length}\`);if(b=ct(b,E),!ne(F)){let T=F instanceof ht?", use sig.toBytes()":"";throw new TypeError("verify expects Uint8Array signature"+T)}Ot(F,v);try{let T=ht.fromBytes(F,v),q=t.fromBytes(R);if(q.is0()||g&&T.hasHighS())return!1;let{r:H,s:G}=T,K=St(b),C=c.inv(G),lt=c.create(K*C),st=c.create(H*C),ot=t.BASE.mulAddUnsafe(lt,q,st);if(ot.is0())return!1;let U=ot.toAffine();return!(c.create(U.x)!==H||v==="recovered"&&T.recovery!==yt(U.x,U.y,H))}catch(T){return!1}}function Lt(F,b,R={}){let{prehash:y}=mn(R,S);return b=ct(b,y),ht.fromBytes(F,"recovered").recoverPublicKey(b).toBytes()}return Object.freeze({keygen:x,getPublicKey:d,getSharedSecret:w,utils:p,lengths:L,Point:t,sign:_t,verify:Dt,recoverPublicKey:Lt,Signature:ht,hash:n})}var Or={p:BigInt("0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff"),n:BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551"),h:BigInt(1),a:BigInt("0xffffffff00000001000000000000000000000000fffffffffffffffffffffffc"),b:BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b"),Gx:BigInt("0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296"),Gy:BigInt("0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5")};var _r=vf(Or),Uf=Lf(_r,ve);globalThis.NatBeamNoble={gcm:qn,sha256:ve,p256:Uf};})();
/*! Bundled license information:

@noble/ciphers/utils.js:
  (*! noble-ciphers - MIT License (c) 2023 Paul Miller (paulmillr.com) *)

@noble/curves/utils.js:
@noble/curves/abstract/modular.js:
@noble/curves/abstract/curve.js:
@noble/curves/abstract/der.js:
@noble/curves/abstract/weierstrass.js:
@noble/curves/nist.js:
  (*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) *)
*/</script>
<script>
(function () {
  "use strict";
  const N = globalThis.NatBeamNoble;
  const TE = new TextEncoder();
  const TD = new TextDecoder();
  const CHUNK_SIZE = 64 * 1024;
  const SAS_WORDS = [
    "amber","anchor","arch","atlas","badge","beacon","birch","bridge",
    "canyon","cedar","cinder","cobalt","comet","compass","copper","coral",
    "crane","crest","drift","ember","falcon","fjord","flint","frost",
    "glacier","granite","harbor","hawk","horizon","ivory","juniper","keel",
    "lantern","larch","ledge","lichen","linden","maple","marble","meadow",
    "mesa","north","oak","ochre","orbit","osprey","pebble","pine",
    "plume","prism","quartz","raven","ridge","river","sable","sage",
    "signal","slate","sparrow","spire","spruce","stone","summit","timber"
  ];

  function randBytes(n) {
    const out = new Uint8Array(n);
    crypto.getRandomValues(out);
    return out;
  }
  function b64uEnc(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
  }
  function b64uDec(str) {
    const norm = String(str || "").trim().replace(/-/g, "+").replace(/_/g, "/");
    const pad = norm + "===".slice((norm.length + 3) % 4);
    const bin = atob(pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToHex(bytes) {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  function uuid() {
    const b = randBytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = bytesToHex(b);
    return h.slice(0,8)+"-"+h.slice(8,12)+"-"+h.slice(12,16)+"-"+h.slice(16,20)+"-"+h.slice(20);
  }
  function fmtBytes(n) {
    if (!Number.isFinite(n) || n <= 0) return "0 B";
    const u = ["B","KB","MB","GB"]; let i = 0; let v = n;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v.toFixed(0) : v.toFixed(v >= 100 ? 0 : 1)) + " " + u[i];
  }
  function safeName(s) {
    return String(s || "file.bin").replace(/[\\\\/:*?"<>|\\x00-\\x1f]/g, "_").trim().slice(0, 180) || "file.bin";
  }
  function normRoom(r) {
    const c = String(r || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    return c.length === 8 ? c.slice(0, 4) + "-" + c.slice(4) : String(r || "").trim().toUpperCase();
  }
  function detectClient() {
    const ua = navigator.userAgent || "";
    const lo = ua.toLowerCase();
    const deviceType = /ipad|tablet|playbook|silk/.test(lo) ? "tablet" : /mobi|android|iphone|ipod/.test(lo) ? "mobile" : "desktop";
    const os = /Windows/i.test(ua) ? "Windows" : /iPhone|iPad|iPod/i.test(ua) ? "iOS" : /Android/i.test(ua) ? "Android" : /Mac OS X/i.test(ua) ? "macOS" : /Linux/i.test(ua) ? "Linux" : "OS";
    const browser = /Edg\\//i.test(ua) ? "Edge" : /Firefox\\//i.test(ua) ? "Firefox" : /Chrome\\//i.test(ua) ? "Chrome" : /Safari\\//i.test(ua) ? "Safari" : "Browser";
    return { deviceType, os, browser, name: os + (deviceType === "desktop" ? " Browser" : " Phone") };
  }
  function chunkAad(id, idx) {
    return TE.encode("natbeam-chunk-v2|" + id + "|" + (idx >>> 0));
  }
  function canonicalHostPayload(kind, room, hostPub, targetId, seq, issuedAt) {
    return TE.encode("natbeam-host-v2|" + kind + "|" + normRoom(room) + "|" + hostPub + "|" + targetId + "|" + seq + "|" + issuedAt);
  }
  function canonicalPairAckPayload(room, hostPub, hostEcdhPub, clientIdPub, clientEcdhPub, issuedAt) {
    return TE.encode("natbeam-pair-v2|" + normRoom(room) + "|" + hostPub + "|" + hostEcdhPub + "|" + clientIdPub + "|" + clientEcdhPub + "|" + issuedAt);
  }
  function computeHostFp(pubOrFp) {
    const trimmed = String(pubOrFp || "").trim();
    if (!trimmed) return "";
    try {
      const raw = b64uDec(trimmed);
      if (raw.length === 16) return b64uEnc(raw);
      return b64uEnc(N.sha256(raw).subarray(0, 16));
    } catch (e) { return ""; }
  }
  function validateFileOffer(size, chunkSize, total) {
    if (!Number.isFinite(size) || size < 0) return false;
    if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > 1048576) return false;
    if (!Number.isInteger(total) || total < 0 || total > 262144) return false;
    const expected = size === 0 ? 0 : Math.ceil(size / chunkSize);
    return total === expected;
  }
  function computePairwiseSas(room, pubA, pubB) {
    const arr = [pubA, pubB].sort();
    const d = N.sha256(TE.encode("NATBeam-SAS-v2|" + normRoom(room) + "|" + arr[0] + "|" + arr[1]));
    return [
      SAS_WORDS[d[0] % SAS_WORDS.length],
      SAS_WORDS[d[1] % SAS_WORDS.length],
      SAS_WORDS[d[2] % SAS_WORDS.length],
      SAS_WORDS[d[3] % SAS_WORDS.length]
    ];
  }
  function packChunk(id, idx, iv, ct) {
    const idb = TE.encode(id);
    const out = new Uint8Array(1 + idb.length + 4 + 12 + ct.length);
    out[0] = idb.length; out.set(idb, 1);
    new DataView(out.buffer).setUint32(1 + idb.length, idx >>> 0, false);
    out.set(iv, 1 + idb.length + 4);
    out.set(ct, 1 + idb.length + 16);
    return out;
  }
  function unpackChunk(buf) {
    const idLen = buf[0];
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    return {
      id: TD.decode(buf.subarray(1, 1 + idLen)),
      idx: dv.getUint32(1 + idLen, false),
      iv: buf.subarray(1 + idLen + 4, 1 + idLen + 16),
      ct: buf.subarray(1 + idLen + 16)
    };
  }
  const V3_VERSION = 3;
  const V3_SUITE = "P256-HKDF-SHA256-AES256GCM";
  const V3_FRAME_MAGIC = 0x03;
  const DIR_I2R = 1;
  const DIR_R2I = 2;
  const REPLAY_SIZE = 256;
  const SAS_WORDS_256 = [
    "acorn","adobe","agate","alder","amber","anchor","anvil","apple","apron","arbor","arch","aspen","atlas","attic","badge","bamboo",
    "basil","basin","beach","beacon","beech","bell","berry","birch","bison","blade","bloom","board","boat","bolt","book","booth",
    "bough","bowl","branch","brass","bread","brick","bridge","brook","brush","buckle","bulb","buoy","cabin","cable","cactus","cairn",
    "camel","canal","candle","canoe","canyon","cape","card","carpet","cart","carve","castle","cedar","cellar","chain","chalk","chart",
    "chest","chime","chip","cider","cinder","circle","clamp","clay","cliff","cloak","clock","cloud","clover","coach","coast","cobalt",
    "coin","collar","comet","cone","copper","coral","cord","cork","corner","cotton","cove","craft","crane","crate","creek","crest",
    "crown","crumb","cube","cup","curve","daisy","dawn","deck","delta","denim","desk","dial","dock","dome","door","dove",
    "drift","drum","dune","dusk","eagle","earth","easel","echo","edge","elm","ember","entry","fable","falcon","farm","fence",
    "fern","ferry","field","fig","finch","fjord","flag","flame","flask","flax","flint","flock","floor","flour","flute","foam",
    "fog","ford","forest","forge","fork","fort","fox","frame","frost","fruit","gable","garden","gate","gauge","gecko","gem",
    "giant","ginger","glade","glass","glen","globe","glove","gold","goose","grain","grape","grass","gravel","grove","guide","gull",
    "harbor","harp","hatch","haven","hawk","hazel","hearth","heath","hedge","helm","herb","heron","hill","hinge","hive","hollow",
    "honey","hood","hook","horn","horse","house","hull","index","ink","inlet","iris","iron","island","ivory","jade","jar",
    "jay","jet","joint","keel","kelp","kernel","kettle","key","kiln","kite","knot","label","lace","ladder","lake","lamp",
    "lance","lane","larch","lark","latch","lawn","leaf","ledge","lemon","lens","level","lichen","light","lilac","lime","linen",
    "link","lion","lock","lodge","loft","log","loom","loop","lotus","lute","lynx","maple","marble","marsh","mast","meadow"
  ];
  function u8(v) { return new Uint8Array([v & 0xff]); }
  function u32be(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, false); return b; }
  function u64be(v) {
    const b = new Uint8Array(8);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, Math.floor(v / 4294967296) >>> 0, false);
    dv.setUint32(4, v >>> 0, false);
    return b;
  }
  function readU64be(bytes, off) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset + off, 8);
    return dv.getUint32(0, false) * 4294967296 + dv.getUint32(4, false);
  }
  function concatBytes(...parts) {
    let total = 0; for (const p of parts) total += p.length;
    const out = new Uint8Array(total); let pos = 0;
    for (const p of parts) { out.set(p, pos); pos += p.length; }
    return out;
  }
  function canonicalBytes(...fields) {
    const enc = fields.map((f) => typeof f === "string" ? TE.encode(f) : f);
    let total = 0; for (const p of enc) total += 4 + p.length;
    const out = new Uint8Array(total); const dv = new DataView(out.buffer); let pos = 0;
    for (const p of enc) { dv.setUint32(pos, p.length, false); pos += 4; out.set(p, pos); pos += p.length; }
    return out;
  }
  function ctEq(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
    return d === 0;
  }
  function hmacSha256(key, msg) {
    const bs = 64;
    const k = key.length > bs ? N.sha256(key) : key;
    const ipad = new Uint8Array(bs); const opad = new Uint8Array(bs);
    for (let i = 0; i < bs; i++) { const kv = i < k.length ? k[i] : 0; ipad[i] = kv ^ 0x36; opad[i] = kv ^ 0x5c; }
    return N.sha256(concatBytes(opad, N.sha256(concatBytes(ipad, msg))));
  }
  function hkdfExtract(salt, ikm) {
    return hmacSha256(salt && salt.length ? salt : new Uint8Array(32), ikm);
  }
  function hkdfExpand(prk, info, len) {
    const n = Math.ceil(len / 32);
    const out = new Uint8Array(n * 32);
    let prev = new Uint8Array(0);
    for (let i = 1; i <= n; i++) {
      prev = hmacSha256(prk, concatBytes(prev, info, u8(i)));
      out.set(prev, (i - 1) * 32);
    }
    return out.subarray(0, len);
  }
  function validateP256Point(raw) {
    if (!raw || raw.length !== 65 || raw[0] !== 0x04) return false;
    let xo = 0, yo = 0;
    for (let i = 1; i < 33; i++) xo |= raw[i];
    for (let i = 33; i < 65; i++) yo |= raw[i];
    return xo !== 0 && yo !== 0;
  }
  function v3SessionId(r, iNonce, rNonce) {
    return N.sha256(canonicalBytes("NATBeam-v3-sid", normRoom(r), iNonce, rNonce)).subarray(0, 16);
  }
  function v3TranscriptHash(t) {
    return N.sha256(canonicalBytes(
      "NATBeam-v3-transcript", u8(V3_VERSION), V3_SUITE, normRoom(t.roomCode), t.sessionId,
      t.transport, t.initiatorInstanceId, t.responderInstanceId,
      t.initiatorIdPub, t.responderIdPub, t.initiatorEcdhPub, t.responderEcdhPub,
      t.initiatorNonce, t.responderNonce,
      u8(t.initiatorIsHost ? 1 : 0), u8(t.responderIsHost ? 1 : 0),
      t.hasRoomKey ? "v3|rk=1" : "v3|rk=0"
    ));
  }
  function v3SigPayload(role, tHash) {
    return canonicalBytes(role === "initiator" ? "NATBeam-v3-sig-init" : "NATBeam-v3-sig-resp", tHash);
  }
  function v3DeriveSchedule(sharedX32, tHash, rk32) {
    const ikm = rk32 ? concatBytes(sharedX32, rk32) : sharedX32;
    const prk = hkdfExtract(tHash, ikm);
    const exp = (lbl, len) => hkdfExpand(prk, TE.encode(lbl), len);
    return {
      i2rCtrlKey: exp("nb3|i2r|ctrl|key", 32),
      r2iCtrlKey: exp("nb3|r2i|ctrl|key", 32),
      i2rDataKey: exp("nb3|i2r|data|key", 32),
      r2iDataKey: exp("nb3|r2i|data|key", 32),
      i2rCtrlIvSalt: exp("nb3|i2r|ctrl|iv", 4),
      r2iCtrlIvSalt: exp("nb3|r2i|ctrl|iv", 4),
      i2rDataIvSalt: exp("nb3|i2r|data|iv", 4),
      r2iDataIvSalt: exp("nb3|r2i|data|iv", 4),
      confirmInitKey: exp("nb3|confirm|init", 32),
      confirmRespKey: exp("nb3|confirm|resp", 32),
      sasSecret: exp("nb3|sas", 32)
    };
  }
  function v3ConfirmMac(role, key, tHash) {
    return hmacSha256(key, canonicalBytes(role === "initiator" ? "NATBeam-v3-confirm-init" : "NATBeam-v3-confirm-resp", tHash));
  }
  function v3DeriveSas(sasSecret, tHash) {
    const d = N.sha256(canonicalBytes("NATBeam-v3-sas", sasSecret, tHash));
    const words = [0,1,2,3,4,5].map((i) => SAS_WORDS_256[d[i]]);
    const code = String((((d[6] << 8) | d[7]) % 10000)).padStart(4, "0");
    return { words, code };
  }
  function v3Iv(salt, seq) { return concatBytes(salt, u64be(seq)); }
  function v3CtrlAad(sid, dir, seq) { return canonicalBytes("nb3-ctrl", u8(V3_VERSION), sid, u8(dir), u64be(seq)); }
  function v3DataAad(sid, dir, seq, id, idx) { return canonicalBytes("nb3-data", u8(V3_VERSION), sid, u8(dir), u64be(seq), id, u32be(idx)); }
  function makeReplayWindow() {
    let maxSeq = -1;
    const words = new Uint32Array(REPLAY_SIZE / 32);
    return {
      canAccept(seq) {
        if (!Number.isInteger(seq) || seq < 0 || seq > 0xffffffff) return false;
        if (maxSeq < 0 || seq > maxSeq) return true;
        const delta = maxSeq - seq;
        if (delta >= REPLAY_SIZE) return false;
        return ((words[delta >>> 5] >>> (delta & 31)) & 1) === 0;
      },
      mark(seq) {
        if (!this.canAccept(seq)) return false;
        if (maxSeq < 0) { maxSeq = seq; words.fill(0); words[0] = 1; return true; }
        if (seq > maxSeq) {
          const shift = seq - maxSeq;
          if (shift >= REPLAY_SIZE) { words.fill(0); }
          else {
            const ws = shift >>> 5; const bs = shift & 31;
            for (let i = words.length - 1; i >= 0; i--) {
              const src = i - ws;
              if (src < 0) { words[i] = 0; continue; }
              let v = (words[src] << bs) >>> 0;
              if (bs > 0 && src - 1 >= 0) v = (v | (words[src - 1] >>> (32 - bs))) >>> 0;
              words[i] = v;
            }
          }
          maxSeq = seq; words[0] = (words[0] | 1) >>> 0; return true;
        }
        const delta = maxSeq - seq;
        words[delta >>> 5] = (words[delta >>> 5] | (1 << (delta & 31))) >>> 0;
        return true;
      }
    };
  }
  function createV3Ctx(role, sid, sch) {
    const isInit = role === "initiator";
    return {
      role, sessionId: sid.slice(),
      sendDir: isInit ? DIR_I2R : DIR_R2I,
      recvDir: isInit ? DIR_R2I : DIR_I2R,
      sendCtrlKey: (isInit ? sch.i2rCtrlKey : sch.r2iCtrlKey).slice(),
      recvCtrlKey: (isInit ? sch.r2iCtrlKey : sch.i2rCtrlKey).slice(),
      sendDataKey: (isInit ? sch.i2rDataKey : sch.r2iDataKey).slice(),
      recvDataKey: (isInit ? sch.r2iDataKey : sch.i2rDataKey).slice(),
      sendCtrlSalt: (isInit ? sch.i2rCtrlIvSalt : sch.r2iCtrlIvSalt).slice(),
      recvCtrlSalt: (isInit ? sch.r2iCtrlIvSalt : sch.i2rCtrlIvSalt).slice(),
      sendDataSalt: (isInit ? sch.i2rDataIvSalt : sch.r2iDataIvSalt).slice(),
      recvDataSalt: (isInit ? sch.r2iDataIvSalt : sch.i2rDataIvSalt).slice(),
      sendCtrlSeq: 0, sendDataSeq: 0,
      recvCtrlReplay: makeReplayWindow(), recvDataReplay: makeReplayWindow()
    };
  }
  function zeroV3Ctx(ctx) {
    if (!ctx) return;
    ctx.sendCtrlKey.fill(0); ctx.recvCtrlKey.fill(0);
    ctx.sendDataKey.fill(0); ctx.recvDataKey.fill(0);
    ctx.sessionId.fill(0);
  }
  function packChunkV3(id, idx, seq, ct) {
    const idb = TE.encode(id);
    const out = new Uint8Array(2 + idb.length + 12 + ct.length);
    out[0] = V3_FRAME_MAGIC; out[1] = idb.length;
    out.set(idb, 2);
    new DataView(out.buffer).setUint32(2 + idb.length, idx >>> 0, false);
    out.set(u64be(seq), 2 + idb.length + 4);
    out.set(ct, 2 + idb.length + 12);
    return out;
  }
  function unpackChunkV3(buf) {
    if (buf.length < 31 || buf[0] !== V3_FRAME_MAGIC) throw new Error("Unsupported v3 chunk");
    const idLen = buf[1]; const hdr = 2 + idLen + 12;
    if (!idLen || buf.length < hdr + 16) throw new Error("Malformed v3 chunk");
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    return {
      id: TD.decode(buf.subarray(2, 2 + idLen)),
      idx: dv.getUint32(2 + idLen, false),
      seq: readU64be(buf, 2 + idLen + 4),
      ct: buf.subarray(hdr)
    };
  }
  function encControlV3(ctx, obj) {
    const seq = ctx.sendCtrlSeq++;
    const iv = v3Iv(ctx.sendCtrlSalt, seq);
    const aad = v3CtrlAad(ctx.sessionId, ctx.sendDir, seq);
    const ct = N.gcm(ctx.sendCtrlKey, iv, aad).encrypt(TE.encode(JSON.stringify(obj)));
    return JSON.stringify({ _nb3: { s: seq, ct: b64uEnc(ct) } });
  }
  function decControlV3(ctx, env) {
    const s = env && env._nb3 ? env._nb3.s : -1;
    const ctB = env && env._nb3 ? env._nb3.ct : "";
    if (!Number.isInteger(s) || !ctB || !ctx.recvCtrlReplay.canAccept(s)) throw new Error("Replay/bad ctrl");
    const pt = N.gcm(ctx.recvCtrlKey, v3Iv(ctx.recvCtrlSalt, s), v3CtrlAad(ctx.sessionId, ctx.recvDir, s)).decrypt(b64uDec(ctB));
    if (!ctx.recvCtrlReplay.mark(s)) throw new Error("Replay ctrl");
    return JSON.parse(TD.decode(pt));
  }
  function encControl(keyBytes, obj) {
    const iv = randBytes(12);
    const ct = N.gcm(keyBytes, iv).encrypt(TE.encode(JSON.stringify(obj)));
    return JSON.stringify({ _wt: { iv: b64uEnc(iv), ct: b64uEnc(ct) } });
  }
  function decControl(keyBytes, raw) {
    const env = JSON.parse(raw);
    if (!env || !env._wt || !env._wt.iv || !env._wt.ct) return null;
    const pt = N.gcm(keyBytes, b64uDec(env._wt.iv)).decrypt(b64uDec(env._wt.ct));
    return JSON.parse(TD.decode(pt));
  }
  function signV3(role, tHash) {
    const sig = N.p256.sign(v3SigPayload(role, tHash), idPriv, { prehash: true, lowS: false });
    return b64uEnc(sig);
  }
  function verifyV3(pubBytes, role, tHash, sigB64u) {
    try { return N.p256.verify(b64uDec(sigB64u), v3SigPayload(role, tHash), pubBytes, { prehash: true, lowS: false }); }
    catch (e) { return false; }
  }

  const sp = new URLSearchParams(location.search);
  const hp = new URLSearchParams(location.hash.replace(/^#/, ""));
  let room = sp.get("room") ? normRoom(sp.get("room")) : "";
  const urlKeyRaw = hp.get("k") || "";
  let pinnedHostPub = hp.get("h") || "";
  let pinnedHostFp = hp.get("hf") || (pinnedHostPub ? computeHostFp(pinnedHostPub) : "");
  const BLOB_GRACE_MS = 10 * 60 * 1000;
  let keyBytes = null;
  let v3Ctx = null;
  let v3Sas = null;
  let pendingHs = null;
  const isIpOnlyMode = !(room && urlKeyRaw);
  const idPriv = N.p256.utils.randomSecretKey();
  const idPubBytes = N.p256.getPublicKey(idPriv, false);
  const idPubB64u = b64uEnc(idPubBytes);
  const ecdhPriv = N.p256.utils.randomSecretKey();
  const ecdhPubBytes = N.p256.getPublicKey(ecdhPriv, false);
  const ecdhPubB64u = b64uEnc(ecdhPubBytes);
  const localNonce = randBytes(32);
  const myInstanceId = uuid();
  const client = detectClient();

  let ws = null;
  let approved = false;
  let sessionClosed = false;
  let lastHostSeq = 0;
  let heartbeatTimer = null;
  const incoming = new Map();
  const activeSends = new Set();
  const cancelledSends = new Set();
  const transfers = new Map();
  const blobs = new Map();
  const blobTimers = new Map();
  const notes = [];

  const elConn = document.getElementById("connState");
  const elHost = document.getElementById("hostStatus");
  const elRoom = document.getElementById("roomDisplay");
  const elMode = document.getElementById("modeLabel");
  const elSas = document.getElementById("sasRow");
  const elMsg = document.getElementById("statusMsg");
  const elChoose = document.getElementById("chooseBtn");
  const elFile = document.getElementById("fileInput");
  const elDrop = document.getElementById("dropZone");
  const elTxCount = document.getElementById("txCount");
  const elTxList = document.getElementById("txList");
  const elClearFin = document.getElementById("clearFinishedBtn");
  const elNoteIn = document.getElementById("noteInput");
  const elNoteBtn = document.getElementById("sendNoteBtn");
  const elNoteList = document.getElementById("noteList");
  const elEndBtn = document.getElementById("endBtn");
  const elClosed = document.getElementById("closedCard");
  const elActive = document.getElementById("activeWrap");
  const elReconnect = document.getElementById("reconnectBtn");

  elMode.textContent = isIpOnlyMode ? "IP+Port ECDH Pairing" : "QR Invite";
  elRoom.textContent = room || "Pairing…";

  function setControlsEnabled(ok) {
    approved = ok;
    elChoose.disabled = !ok;
    elNoteIn.disabled = !ok;
    elNoteBtn.disabled = !ok;
  }
  function showSas() {
    if (v3Sas) {
      elSas.textContent = "Verify: " + v3Sas.words.join(" · ") + "  [" + v3Sas.code + "]";
      elSas.classList.remove("hidden");
    } else if (room && pinnedHostPub) {
      const words = computePairwiseSas(room, idPubB64u, pinnedHostPub);
      elSas.textContent = "Verify: " + words.join("-");
      elSas.classList.remove("hidden");
    }
  }
  function renderNotes() {
    elNoteList.innerHTML = "";
    notes.forEach((n) => {
      const d = document.createElement("div");
      d.className = "note";
      const h = document.createElement("div");
      h.className = "meta";
      h.style.margin = "0 0 2px";
      h.textContent = n.sender;
      const b = document.createElement("div");
      b.style.whiteSpace = "pre-wrap";
      b.style.wordBreak = "break-word";
      b.textContent = n.text;
      d.appendChild(h); d.appendChild(b);
      elNoteList.appendChild(d);
    });
  }
  function releaseBlob(id, status, detail) {
    const timer = blobTimers.get(id);
    if (timer) { clearTimeout(timer); blobTimers.delete(id); }
    const u = blobs.get(id);
    if (u) { URL.revokeObjectURL(u); blobs.delete(id); }
    const t = transfers.get(id);
    if (t) {
      t.status = status;
      t.detail = detail;
    }
    renderTransfers();
  }
  function scheduleBlobAutoRelease(id) {
    const prev = blobTimers.get(id);
    if (prev) clearTimeout(prev);
    blobTimers.set(id, setTimeout(() => {
      const t = transfers.get(id);
      if (t) releaseBlob(id, "freed", fmtBytes(t.size) + " · Saved · memory released");
    }, BLOB_GRACE_MS));
  }
  function renderTransfers() {
    const arr = Array.from(transfers.values()).sort((a,b) => b.ts - a.ts);
    elTxCount.textContent = String(arr.length);
    const hasFin = arr.some((t) => t.status !== "active");
    elClearFin.classList.toggle("hidden", !hasFin);
    if (!arr.length) {
      elTxList.innerHTML = '<div class="meta">Sent and received files appear here.</div>';
      return;
    }
    elTxList.innerHTML = "";
    arr.forEach((t) => {
      const item = document.createElement("div");
      item.className = "item";
      const top = document.createElement("div");
      top.className = "row";
      const name = document.createElement("span");
      name.style.fontWeight = "600"; name.style.wordBreak = "break-all"; name.textContent = t.name;
      top.appendChild(name);
      const actions = document.createElement("div");
      actions.style.display = "flex"; actions.style.gap = "6px";
      const url = blobs.get(t.id);
      if (t.status === "active" && (activeSends.has(t.id) || incoming.has(t.id))) {
        const c = document.createElement("button");
        c.className = "btn danger"; c.style.padding = "5px 9px"; c.style.fontSize = "11px";
        c.textContent = "Cancel";
        c.onclick = () => {
          cancelledSends.add(t.id);
          activeSends.delete(t.id);
          incoming.delete(t.id);
          sendEncrypted({ kind: "file:cancel", id: t.id });
          t.status = "cancelled"; t.detail = fmtBytes(t.size) + " · Cancelled";
          renderTransfers();
        };
        actions.appendChild(c);
      } else if (url) {
        const a = document.createElement("button");
        a.className = "btn primary"; a.style.padding = "5px 9px"; a.style.fontSize = "11px";
        a.textContent = t.status === "saved" ? "Save again" : "Save";
        a.onclick = () => {
          const link = document.createElement("a");
          link.href = url; link.download = t.name; document.body.appendChild(link); link.click(); link.remove();
          t.status = "saved";
          t.detail = fmtBytes(t.size) + " · Downloaded · auto-clears in 10 min";
          scheduleBlobAutoRelease(t.id);
          renderTransfers();
        };
        actions.appendChild(a);
        const f = document.createElement("button");
        f.className = "btn"; f.style.padding = "5px 9px"; f.style.fontSize = "11px";
        f.textContent = "Free RAM";
        f.onclick = () => releaseBlob(t.id, "freed", fmtBytes(t.size) + " · Memory freed");
        actions.appendChild(f);
      }
      top.appendChild(actions);
      const det = document.createElement("div");
      det.className = "meta mono"; det.textContent = t.detail;
      const bar = document.createElement("div");
      bar.className = "bar" + (t.status === "ok" || t.status === "saved" ? " ok" : t.status === "bad" || t.status === "cancelled" ? " bad" : "");
      const fill = document.createElement("div");
      fill.style.width = Math.max(0, Math.min(100, t.pct)) + "%";
      bar.appendChild(fill);
      item.appendChild(top); item.appendChild(det); item.appendChild(bar);
      elTxList.appendChild(item);
    });
  }

  function sendEncrypted(obj) {
    if (!ws || ws.readyState !== 1) return;
    if (v3Ctx) { ws.send(encControlV3(v3Ctx, obj)); return; }
    if (keyBytes) ws.send(encControl(keyBytes, obj));
  }
  function sendHsInit() {
    const msg = {
      kind: "hs:init", v: V3_VERSION, suite: V3_SUITE,
      room: isIpOnlyMode ? "" : room, instanceId: myInstanceId,
      idPub: idPubB64u, ecdhPub: ecdhPubB64u, nonce: b64uEnc(localNonce),
      isHost: false, createdAt: Date.now(), hasRoomKey: !isIpOnlyMode,
      name: client.name, deviceType: client.deviceType, os: client.os, browser: client.browser
    };
    if (isIpOnlyMode) {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
    } else {
      sendEncrypted(msg);
    }
  }
  function stopHeartbeat() {
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  }
  function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = setInterval(() => {
      if (ws && ws.readyState === 1 && v3Ctx) sendEncrypted({ kind: "ping", ts: Date.now() });
    }, 8000);
  }
  function endSession() {
    sessionClosed = true;
    stopHeartbeat();
    try { if (ws && ws.readyState === 1 && v3Ctx) sendEncrypted({ kind: "bye", reason: "session_ended" }); } catch (e) {}
    try { if (ws) ws.close(); } catch (e) {}
    ws = null; zeroV3Ctx(v3Ctx); v3Ctx = null;
    if (keyBytes) keyBytes.fill(0); keyBytes = null; pendingHs = null; setControlsEnabled(false);
    blobTimers.forEach((tm) => clearTimeout(tm)); blobTimers.clear();
    blobs.forEach((u) => URL.revokeObjectURL(u)); blobs.clear();
    activeSends.clear(); cancelledSends.clear();
    transfers.clear(); incoming.clear(); notes.length = 0;
    renderTransfers(); renderNotes();
    elActive.classList.add("hidden");
    elClosed.classList.remove("hidden");
    elConn.textContent = "Closed"; elConn.className = "pill bad";
  }

  function finalizeFile(id) {
    const rec = incoming.get(id);
    if (!rec || rec.done) return;
    rec.done = true;
    const hasher = N.sha256.create();
    let totalBytes = 0;
    const parts = [];
    for (let i = 0; i < rec.chunks.length; i++) {
      const part = rec.chunks[i];
      if (part) {
        hasher.update(part);
        totalBytes += part.length;
        parts.push(part);
        rec.chunks[i] = null;
      }
    }
    incoming.delete(id);
    const useSha = Boolean(rec.sha256);
    const ok = useSha ? bytesToHex(hasher.digest()) === rec.sha256 : totalBytes === rec.size;
    if (!ok) {
      parts.length = 0;
      transfers.set(id, { id, name: rec.name, size: rec.size, pct: 100, status: "bad", detail: fmtBytes(rec.size) + " · Hash mismatch", ts: Date.now() });
      renderTransfers();
      sendEncrypted({ kind: "file:verified", id, verified: false, mode: useSha ? "sha256" : "gcm" });
      return;
    }
    const url = URL.createObjectURL(new Blob(parts, { type: rec.mime }));
    blobs.set(id, url);
    transfers.set(id, { id, name: rec.name, size: rec.size, pct: 100, status: "ok", detail: fmtBytes(rec.size) + " · Verified · tap Save", ts: Date.now() });
    renderTransfers();
    sendEncrypted({ kind: "file:verified", id, verified: true, mode: useSha ? "sha256" : "gcm" });
  }

  async function waitWsBuffer() {
    while (ws && ws.readyState === 1 && ws.bufferedAmount > 2 * 1024 * 1024) {
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  async function sendFile(file) {
    if (!approved || !v3Ctx || !ws || ws.readyState !== 1) return;
    const id = uuid();
    const name = safeName(file.name);
    const totalSize = file.size || 0;
    const total = totalSize === 0 ? 0 : Math.ceil(totalSize / CHUNK_SIZE);
    activeSends.add(id);
    transfers.set(id, { id, name, size: totalSize, pct: 0, status: "active", detail: "0 B / " + fmtBytes(totalSize) + " · Streaming…", ts: Date.now() });
    renderTransfers();
    sendEncrypted({ kind: "file:offer", id, name, size: totalSize, mime: file.type || "application/octet-stream", sha256: "", totalChunks: total, chunkSize: CHUNK_SIZE, senderName: client.name });
    const hasher = N.sha256.create();
    try {
      for (let i = 0; i < total; i++) {
        if (cancelledSends.has(id) || !ws || ws.readyState !== 1 || !v3Ctx) break;
        await waitWsBuffer();
        const start = i * CHUNK_SIZE;
        const end = Math.min(totalSize, start + CHUNK_SIZE);
        const slice = new Uint8Array(await file.slice(start, end).arrayBuffer());
        hasher.update(slice);
        const seq = v3Ctx.sendDataSeq++;
        const iv = v3Iv(v3Ctx.sendDataSalt, seq);
        const aad = v3DataAad(v3Ctx.sessionId, v3Ctx.sendDir, seq, id, i);
        const ct = N.gcm(v3Ctx.sendDataKey, iv, aad).encrypt(slice);
        ws.send(packChunkV3(id, i, seq, ct));
        if (i + 1 === total || i % 4 === 0) {
          transfers.set(id, { id, name, size: totalSize, pct: totalSize ? Math.round((end / totalSize) * 100) : 100, status: "active", detail: fmtBytes(end) + " / " + fmtBytes(totalSize), ts: Date.now() });
          renderTransfers();
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      if (cancelledSends.has(id)) {
        cancelledSends.delete(id);
        activeSends.delete(id);
        return;
      }
      const sha = bytesToHex(hasher.digest());
      sendEncrypted({ kind: "file:done", id, sha256: sha });
      transfers.set(id, { id, name, size: totalSize, pct: 100, status: "active", detail: fmtBytes(totalSize) + " · Verifying…", ts: Date.now() });
      renderTransfers();
    } finally {
      activeSends.delete(id);
    }
  }

  function handleEncryptedMsg(msg) {
    if (!msg || !msg.kind) return;
    if (msg.kind === "ping") { sendEncrypted({ kind: "pong", ts: Number(msg.ts || Date.now()) }); return; }
    if (msg.kind === "pong") return;
    if (msg.kind === "bye") {
      setControlsEnabled(false);
      elHost.textContent = "Host disconnected"; elHost.className = "pill bad";
      elMsg.textContent = "The host closed the session.";
      return;
    }
    if (msg.kind === "host:approved" || msg.kind === "host:declined" || msg.kind === "host:kicked") {
      if (!msg.sig || !msg.hostPub || !msg.room || !msg.targetInstanceId || typeof msg.seq !== "number" || typeof msg.issuedAt !== "number") return;
      if (normRoom(msg.room) !== room || msg.targetInstanceId !== myInstanceId) return;
      if (msg.seq <= lastHostSeq) return;
      if (pinnedHostPub && msg.hostPub !== pinnedHostPub) return;
      if (pinnedHostFp && computeHostFp(msg.hostPub) !== pinnedHostFp) return;
      const payload = canonicalHostPayload(msg.kind, msg.room, msg.hostPub, msg.targetInstanceId, msg.seq, msg.issuedAt);
      let ok = false;
      try { ok = N.p256.verify(b64uDec(msg.sig), payload, b64uDec(msg.hostPub), { prehash: true, lowS: false }); } catch (e) { ok = false; }
      if (!ok) {
        elMsg.textContent = "Rejected forged host message (invalid signature).";
        return;
      }
      lastHostSeq = msg.seq;
      if (!pinnedHostPub) pinnedHostPub = msg.hostPub;
      if (!pinnedHostFp) pinnedHostFp = computeHostFp(msg.hostPub);
      showSas();
      if (msg.kind === "host:approved") {
        setControlsEnabled(true);
        elHost.textContent = "Approved"; elHost.className = "pill ok";
        elMsg.textContent = "Host verified and approved this device. Ready for files and notes.";
      } else {
        setControlsEnabled(false);
        elHost.textContent = msg.kind === "host:kicked" ? "Removed" : "Declined";
        elHost.className = "pill bad";
        elMsg.textContent = "Host ended access for this device.";
      }
      return;
    }
    if (!approved) return;
    if (msg.kind === "note") {
      notes.unshift({ sender: msg.senderName || "Host", text: String(msg.text || "") });
      renderNotes();
    } else if (msg.kind === "file:offer") {
      const size = Number(msg.size || 0);
      const chunkSize = Number(msg.chunkSize || CHUNK_SIZE);
      const total = Number(msg.totalChunks || 0);
      if (!validateFileOffer(size, chunkSize, total)) return;
      incoming.set(msg.id, { name: safeName(msg.name), size, mime: msg.mime || "application/octet-stream", sha256: String(msg.sha256 || ""), total, chunks: new Array(total).fill(null), got: 0, bytes: 0, done: false });
      transfers.set(msg.id, { id: msg.id, name: safeName(msg.name), size, pct: 0, status: "active", detail: "0 B / " + fmtBytes(size), ts: Date.now() });
      renderTransfers();
      if (total === 0 && msg.sha256) finalizeFile(msg.id);
    } else if (msg.kind === "file:done") {
      const rec = incoming.get(msg.id);
      if (rec) { rec.sha256 = String(msg.sha256 || rec.sha256); if (rec.got >= rec.total) finalizeFile(msg.id); }
    } else if (msg.kind === "file:cancel") {
      cancelledSends.add(msg.id);
      activeSends.delete(msg.id);
      incoming.delete(msg.id);
      const t = transfers.get(msg.id);
      if (t) { t.status = "cancelled"; t.detail = fmtBytes(t.size) + " · Cancelled by peer"; renderTransfers(); }
    } else if (msg.kind === "file:verified") {
      const t = transfers.get(msg.id);
      if (t) { t.pct = 100; t.status = msg.verified ? "ok" : "bad"; t.detail = fmtBytes(t.size) + (msg.verified ? " · Verified" : " · Hash mismatch"); renderTransfers(); }
    }
  }

  function handleHsResp(p) {
    if (!p || p.kind !== "hs:resp" || p.v !== V3_VERSION || p.suite !== V3_SUITE) return;
    if (!p.room || !p.idPub || !p.ecdhPub || !p.nonce || !p.sig || !p.mac || !p.instanceId) return;
    const msgRoom = normRoom(p.room);
    if (!isIpOnlyMode && msgRoom !== room) { elMsg.textContent = "Room code mismatch."; return; }
    const hostIdPub = b64uDec(p.idPub);
    const hostEcdhPub = b64uDec(p.ecdhPub);
    const hostNonce = b64uDec(p.nonce);
    if (!validateP256Point(hostIdPub) || !validateP256Point(hostEcdhPub) || hostNonce.length !== 32) return;
    if (pinnedHostPub && p.idPub !== pinnedHostPub) { elMsg.textContent = "Host key mismatch."; return; }
    if (pinnedHostFp && computeHostFp(p.idPub) !== pinnedHostFp) { elMsg.textContent = "Host fingerprint mismatch."; return; }
    const hasRk = !isIpOnlyMode && Boolean(keyBytes && keyBytes.length === 32);
    const sid = v3SessionId(msgRoom, localNonce, hostNonce);
    const tHash = v3TranscriptHash({
      roomCode: msgRoom, sessionId: sid, transport: "hotspot_ws",
      initiatorInstanceId: myInstanceId, responderInstanceId: String(p.instanceId),
      initiatorIdPub: idPubBytes, responderIdPub: hostIdPub,
      initiatorEcdhPub: ecdhPubBytes, responderEcdhPub: hostEcdhPub,
      initiatorNonce: localNonce, responderNonce: hostNonce,
      initiatorIsHost: false, responderIsHost: true, hasRoomKey: hasRk
    });
    if (!verifyV3(hostIdPub, "responder", tHash, p.sig)) {
      elMsg.textContent = "Rejected forged Host handshake signature.";
      return;
    }
    const sharedX = N.p256.getSharedSecret(ecdhPriv, hostEcdhPub, false).slice(1, 33);
    const sch = v3DeriveSchedule(sharedX, tHash, hasRk ? keyBytes : null);
    const expectedRespMac = v3ConfirmMac("responder", sch.confirmRespKey, tHash);
    if (!ctEq(b64uDec(p.mac), expectedRespMac)) {
      elMsg.textContent = "Host key confirmation failed.";
      return;
    }
    const initSig = signV3("initiator", tHash);
    const initMac = v3ConfirmMac("initiator", sch.confirmInitKey, tHash);
    room = msgRoom;
    pinnedHostPub = p.idPub;
    pinnedHostFp = computeHostFp(p.idPub);
    elRoom.textContent = room;
    v3Sas = v3DeriveSas(sch.sasSecret, tHash);
    const ctx = createV3Ctx("initiator", sid, sch);
    const confirmMsg = { kind: "hs:confirm", v: V3_VERSION, sig: initSig, mac: b64uEnc(initMac) };
    if (isIpOnlyMode) {
      ws.send(JSON.stringify(confirmMsg));
    } else {
      ws.send(encControl(keyBytes, confirmMsg));
      keyBytes.fill(0);
      keyBytes = null;
    }
    v3Ctx = ctx;
    startHeartbeat();
    showSas();
    elMsg.textContent = "Protocol v3 session verified. Compare Verify words and wait for Host Accept.";
  }

  function connect() {
    if (!isIpOnlyMode) {
      try {
        keyBytes = b64uDec(urlKeyRaw);
        if (keyBytes.length !== 32) throw new Error("Invalid key");
      } catch (e) {
        elConn.textContent = "Invalid link"; elConn.className = "pill bad";
        elMsg.textContent = "Invalid encryption key in link fragment.";
        return;
      }
      showSas();
    }
    const proto = location.protocol === "https:" ? "wss://" : "ws://";
    ws = new WebSocket(proto + location.host + "/ws");
    ws.binaryType = "arraybuffer";
    ws.onopen = () => {
      elConn.textContent = "Connected"; elConn.className = "pill ok";
      elMsg.textContent = "Running Protocol v3 mutual P-256 handshake…";
      sendHsInit();
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        let env;
        try { env = JSON.parse(ev.data); } catch (e) { return; }
        if (v3Ctx) {
          // Strict no-downgrade: once v3Ctx is active, only _nb3 envelopes are accepted.
          if (!env || !env._nb3) return;
          try { handleEncryptedMsg(decControlV3(v3Ctx, env)); }
          catch (e) { elMsg.textContent = "Rejected tampered or replayed control frame."; }
          return;
        }
        try {
          let msg = null;
          if (isIpOnlyMode && env && env.kind === "hs:resp") msg = env;
          else if (!isIpOnlyMode && keyBytes && env && env._wt) msg = decControl(keyBytes, ev.data);
          if (msg && msg.kind === "hs:resp") handleHsResp(msg);
          else if (msg && msg.kind === "hs:error") elMsg.textContent = msg.reason || "Handshake rejected.";
        } catch (e) {
          elMsg.textContent = "Could not complete Protocol v3 handshake.";
        }
      } else if (approved && v3Ctx) {
        try {
          const u = unpackChunkV3(new Uint8Array(ev.data));
          const rec = incoming.get(u.id);
          if (!rec || u.idx < 0 || u.idx >= rec.total) return;
          if (!v3Ctx.recvDataReplay.canAccept(u.seq)) return;
          const pt = N.gcm(v3Ctx.recvDataKey, v3Iv(v3Ctx.recvDataSalt, u.seq), v3DataAad(v3Ctx.sessionId, v3Ctx.recvDir, u.seq, u.id, u.idx)).decrypt(u.ct);
          if (!v3Ctx.recvDataReplay.mark(u.seq)) return;
          if (!rec.chunks[u.idx]) { rec.chunks[u.idx] = pt; rec.got++; rec.bytes += pt.length; }
          if (rec.got >= rec.total || rec.got % 4 === 0) {
            transfers.set(u.id, { id: u.id, name: rec.name, size: rec.size, pct: rec.size ? Math.round((rec.bytes / rec.size) * 100) : 100, status: "active", detail: fmtBytes(rec.bytes) + " / " + fmtBytes(rec.size), ts: Date.now() });
            renderTransfers();
          }
          if (rec.got >= rec.total && rec.sha256) finalizeFile(u.id);
        } catch (e) {
          elMsg.textContent = "Chunk integrity check failed.";
        }
      }
    };
    ws.onclose = () => {
      stopHeartbeat();
      zeroV3Ctx(v3Ctx); v3Ctx = null;
      if (keyBytes) keyBytes.fill(0); keyBytes = null;
      setControlsEnabled(false);
      if (!sessionClosed) {
        elConn.textContent = "Disconnected"; elConn.className = "pill bad";
        elHost.textContent = "Offline"; elHost.className = "pill bad";
      }
    };
  }

  elChoose.onclick = () => elFile.click();
  elFile.onchange = () => { Array.from(elFile.files || []).forEach((f) => sendFile(f)); elFile.value = ""; };
  elDrop.ondragover = (e) => { e.preventDefault(); if (approved) elDrop.classList.add("drag"); };
  elDrop.ondragleave = () => elDrop.classList.remove("drag");
  elDrop.ondrop = (e) => { e.preventDefault(); elDrop.classList.remove("drag"); if (approved) Array.from(e.dataTransfer.files || []).forEach((f) => sendFile(f)); };
  elNoteBtn.onclick = () => {
    const t = elNoteIn.value.trim(); if (!t || !approved) return;
    sendEncrypted({ kind: "note", id: uuid(), senderName: client.name, text: t, sentAt: Date.now() });
    notes.unshift({ sender: "You", text: t }); renderNotes(); elNoteIn.value = "";
  };
  elClearFin.onclick = () => {
    Array.from(transfers.entries()).forEach(([id, t]) => {
      if (t.status !== "active") {
        const tm = blobTimers.get(id); if (tm) { clearTimeout(tm); blobTimers.delete(id); }
        const u = blobs.get(id); if (u) { URL.revokeObjectURL(u); blobs.delete(id); }
        transfers.delete(id);
      }
    });
    renderTransfers();
  };
  elEndBtn.onclick = endSession;
  elReconnect.onclick = () => location.reload();
  window.addEventListener("pagehide", () => {
    try { if (ws && ws.readyState === 1 && v3Ctx) sendEncrypted({ kind: "bye", reason: "pagehide" }); } catch (e) {}
  });
  connect();
})();
</script>
</body>
</html>`;

export const OFFLINE_ASSET_FILES: AndroidProjectFile[] = [
  {
    path: "app/src/main/assets/offline_index.html",
    category: "resources",
    summary: "Self-contained offline web UI served by the Host hotspot server (bundled @noble AES-256-GCM AAD + SHA-256 + P-256 ECDSA/ECDH)",
    content: OFFLINE_INDEX_HTML,
  },
];
