"""Checks the example netlify.toml: valid TOML, no secrets, required headers, SPA fallback, ignore command.
Usage: python3 01_check_netlify_toml.py netlify.toml"""
import re, sys, tomllib

def check(cfg: dict, raw: str) -> list[str]:
    errors = []
    b = cfg.get("build", {})
    for key in ("command", "publish", "functions", "ignore"):
        if key not in b:
            errors.append(f"[build] {key} missing")
    if re.search(r"(sb_secret_|github_pat_|sk-ant-|SECRET|TOKEN)\s*=", raw):
        errors.append("netlify.toml must not contain secrets")
    headers = {h["for"]: h["values"] for h in cfg.get("headers", [])}
    for h in ("Strict-Transport-Security", "X-Content-Type-Options", "Content-Security-Policy"):
        if h not in headers.get("/*", {}):
            errors.append(f"/* is missing {h}")
    if "frame-ancestors 'none'" not in headers.get("/*", {}).get("Content-Security-Policy", ""):
        errors.append("CSP must block framing")
    if headers.get("/sw.js", {}).get("Cache-Control") != "no-cache":
        errors.append("/sw.js must be Cache-Control: no-cache")
    if not any(r["from"] == "/*" and r["status"] == 200 for r in cfg.get("redirects", [])):
        errors.append("SPA fallback rewrite missing")
    return errors

if __name__ == "__main__":
    raw = open(sys.argv[1], encoding="utf-8").read()
    errs = check(tomllib.loads(raw), raw)
    print("FAIL\n- " + "\n- ".join(errs) if errs else "PASS: netlify.toml is valid and safe")
    sys.exit(1 if errs else 0)
