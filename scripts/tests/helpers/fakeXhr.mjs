/** A scriptable XMLHttpRequest. `script(request)` decides what each request does. */
export function fakeXhrFactory(script) {
  const log = { open: 0, peak: 0, requests: [] };
  class FakeXhr {
    upload = {};
    status = 0;
    headers = {};
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.headers[k] = v; }
    send(body) {
      this.body = body;
      this.size = body.size ?? body.byteLength;
      this.live = true;
      log.open++;
      log.peak = Math.max(log.peak, log.open);
      log.requests.push(this);
      setTimeout(() => script(this), 0);
    }
    _end() { if (!this.live) return false; this.live = false; log.open--; return true; }
    progress(loaded) { if (this.live) this.upload.onprogress?.({ lengthComputable: true, loaded, total: this.size }); }
    ok(status = 200) { if (!this.live) return; this.progress(this.size); this._end(); this.status = status; this.onload?.(); }
    fail(status) { if (!this._end()) return; this.status = status; this.onload?.(); }
    drop() { if (this._end()) this.onerror?.(); }
    abort() { if (this._end()) this.onabort?.(); }
  }
  return { createXhr: () => new FakeXhr(), log };
}

export const instantEnv = (slots, createXhr, extra = {}) => ({
  slots,
  createXhr,
  sleep: async () => {},
  waitForOnline: async () => {},
  ...extra,
});
