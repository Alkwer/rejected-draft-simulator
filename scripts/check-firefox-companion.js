import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { createWebServer } from "../src/web-server.js";

const [driverPath, addonPath] = process.argv.slice(2);
if (!driverPath || !addonPath) throw new Error("Provide geckodriver and the signed Violentmonkey 2.50.0 XPI.");
const xpi = await fs.readFile(addonPath);
assert.equal(createHash("sha256").update(xpi).digest("hex"), "5e074465c7fdd31934e5b4664e3d2eac54269df575a0c0db52c843fe9afd81df");
const root = await fs.mkdtemp(path.join(os.tmpdir(),"rd-firefox-companion-"));
const simulator = createWebServer({ fightLogDir:path.join(root,"fights"),steamSaveDir:root,updateDataOnImport:false });
const script = await fs.readFile(new URL("../companion/rejected-draft-companion.user.js",import.meta.url),"utf8");
const exported = await fs.readFile(new URL("../fixtures/synthetic-save.txt",import.meta.url),"utf8");
const listen = (server, port=0) => new Promise((resolve,reject) => server.once("error",reject).listen(port,"127.0.0.1",()=>resolve(server.address().port)));
const close = server => server.listening ? new Promise(resolve => server.close(resolve)) : Promise.resolve();
const game = http.createServer((req,res) => {
  if (req.url === "/companion.user.js") {
    res.writeHead(200,{"content-type":"text/javascript; charset=utf-8"});
    // Exercise the shipped script and grants. Only add the isolated test site's match.
    res.end(script.replace("// @run-at", "// @match        http://127.0.0.1/rejected_draft/*\n// @run-at")); return;
  }
  res.writeHead(200,{"content-type":"text/html"});
  res.end('<title>Local game fixture</title><a href="/companion.user.js">Install companion</a>');
});
let driver, base, id, sessions;
async function wd(method, route, body) {
  const response = await fetch(base+route,{method,headers:{"content-type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
  const {value}=await response.json();
  if (!response.ok) throw new Error(value.message);
  return value;
}
const command=(method, route, body)=>wd(method,"/session/"+id+route,body);
const evaluate=(script,args=[])=>command("POST","/execute/sync",{script,args});
async function until(check,label) {
  const end=Date.now()+25000;
  while(Date.now()<end){const result=await check();if(result)return result;await delay(200);}
  throw new Error("Timed out waiting for "+label);
}
try {
  const port = await listen(game);
  // A clean preferred endpoint prevents a test from sending a save to a user's existing simulator.
  const simulatorPort = await listen(simulator);
  const reservation=net.createServer();const driverPort=await listen(reservation);await close(reservation);
  base="http://127.0.0.1:"+driverPort;
  driver=spawn(path.resolve(driverPath),["--port",String(driverPort)],{windowsHide:true,stdio:"ignore"});
  await until(async()=>{try{return await wd("GET","/status");}catch{return false;}},"driver");
  sessions=await wd("POST","/session",{capabilities:{alwaysMatch:{browserName:"firefox",pageLoadStrategy:"eager",
    "moz:firefoxOptions":{args:[],prefs:{"intl.locale.requested":"en-US","accessibility.force_disabled":-1,"extensions.autoDisableScopes":0,"extensions.enabledScopes":15}}}}});
  id=sessions.sessionId;
  await command("POST","/moz/addon/install",{path:path.resolve(addonPath),temporary:true});
  const fixture="http://127.0.0.1:"+port;
  await command("POST","/url",{url:fixture});
  await evaluate("document.querySelector('a').click()");
  const installed = await until(async()=>{
    for(const handle of await command("GET","/window/handles")){
      await command("POST","/window",{handle});
      const url=await command("GET","/url");
      if(!url.startsWith("moz-extension:"))continue;
      // Firefox exposes the manager's confirmation as browser UI. Activate its
      // accessible button in this disposable browser only, just as a user would.
      const ui = spawn("powershell.exe", ["-NoProfile", "-File", path.resolve("scripts/confirm-test-userscript.ps1"),
        String(sessions.capabilities["moz:processID"])], { windowsHide: true, stdio: "inherit" });
      const [code] = await once(ui, "exit");
      if (code !== 0) throw new Error("The userscript manager did not expose its install button.");
      return true;
    }
  },"the userscript manager's install confirmation");
  assert.ok(installed);
  await command("POST","/window",{handle:(await command("GET","/window/handles"))[0]});
  await command("POST","/url",{url:fixture+"/rejected_draft/"});
  await evaluate("localStorage.setItem('unnamed-battler-save',arguments[0]);",[exported]);
  await until(()=>evaluate("return !!document.querySelector('#rd-simulator-companion-host')?.shadowRoot?.querySelector('[data-rdsc-analyze]')"),"Companion overlay");
  await evaluate("const r=document.querySelector('#rd-simulator-companion-host').shadowRoot; r.querySelector('input[type=url]').value=arguments[0]; [...r.querySelectorAll('button')].find(x=>x.textContent==='Use address').click();",["http://127.0.0.1:"+simulatorPort+"/"]);
  await evaluate("document.querySelector('#rd-simulator-companion-host').shadowRoot.querySelector('[data-rdsc-analyze]').click()");
  await until(()=>evaluate("return /% vs /.test(document.querySelector('#rd-simulator-companion-host').shadowRoot.textContent)"),"live GM forecast");
  const origin = "http://127.0.0.1:" + simulatorPort;
  await command("POST","/refresh",{});
  await until(() => evaluate("return document.querySelector('#rd-simulator-companion-host')?.shadowRoot?.querySelector('input[type=url]')?.value === arguments[0]", [origin+"/"]), "saved simulator origin");
  const existing = new Set(await command("GET","/window/handles"));
  await evaluate("document.querySelector('#rd-simulator-companion-host').shadowRoot.querySelector('[data-rdsc-open]').click()");
  await until(async () => {
    for (const handle of await command("GET","/window/handles")) {
      if (existing.has(handle)) continue;
      await command("POST","/window",{handle});
      if (await command("GET","/url") === origin + "/") return true;
    }
  }, "the configured simulator tab");
  console.log("Firefox + signed Violentmonkey passed installation, live GM forecast, saved settings and opening the configured simulator.");
} finally {
  if(id)await wd("DELETE","/session/"+id).catch(()=>{});
  if(driver&&driver.exitCode===null){const exited=once(driver,"exit");driver.kill();await exited;}
  await Promise.all([close(game),close(simulator)]);
  await fs.rm(root,{recursive:true,force:true});
}
