import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TelemetryLedger } from "../../dist/daemon/telemetry.js";
import { reviewHistory } from "../../dist/daemon/evolution.js";
import { recommendDelegation } from "../../dist/mcp/delegation.js";
import { createDefaultConfig, SUBMUX_VERSION } from "../../dist/shared/schema.js";

// These are policy expectations, not model quality scores. Use real normalized
// file paths in a new directory. No source text or inference is needed.
export async function transferTrial() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"submux-scope-")));
  const ledger = new TelemetryLedger(root);
  const config = createDefaultConfig();
  config.enabled = true;
  config.routing.strategy = "economy";
  config.evolution.enabled = true;
  const now = Date.now();
  const targets = ["source.ts","second.ts"];
  try {
    for (const dir of [root,path.join(root,"other")]) {
      fs.mkdirSync(dir,{recursive:true});
      for (const file of [...targets,"source.js","second.js","a.ts","auth.ts"])
        fs.writeFileSync(path.join(dir,file),"export {};\n".repeat(120));
    }
    ledger.configure(config);
    function record(i,paths,group) {
      const time = new Date(now-(10-i)*4000).toISOString();
      return ledger.recordRunOutcome({
        runId:"r"+i, sessionId:"s"+i, turnIndex:1, workspaceKey:root, writePaths:paths,
        status:"completed", startedAt:time, finishedAt:time, backend:"codex", model:"sample", reasoningEffort:"medium",
        permission:"workspace-write", lockMode:"shared-cooperative", batchId:group,
        scopeAudit:{auditStatus:"verified",clean:true,modifiedPaths:paths},
        routingDecision:{triggerMode:"auto",source:"profile",scenario:"coding",decisionMs:0,
          permissionClampedTo:"workspace-write",candidates:[]},
        timing:{queuedMs:0,runningMs:500,totalMs:500},
        usage:{inputTokens:10000,outputTokens:100,totalTokens:10100}
      });
    }
    const rows = [record(0,["a.ts"],"A"),record(1,["b.ts"],"A"),record(2,["a.ts","b.ts"]),
      record(3,["c.ts"],"B"),record(4,["d.ts"],"B"),record(5,["c.ts","d.ts"])];
    const later = record(6,targets);
    const repeated = [...rows.slice(0,3), ...rows.slice(3).map((r,i)=>({...r,scopeKeys:rows[i].scopeKeys}))];
    const mutate = patch => [...rows.slice(0,5),{...rows[5],...patch}];
    const data = [];
    async function probe(id, expected, history=rows, extra={}, cwd=root, cfg=config) {
      const { adjustments } = reviewHistory(history,{evolution:cfg.evolution,strategy:cfg.routing.strategy},now);
      const answer = await recommendDelegation({config:cfg,adjustments},cwd,{
        prompt:"Implement two utilities", taskScenario:"coding", taskComplexity:"medium",
        permission:"workspace-write", independentPaths:true, writePaths:targets, ...extra
      });
      const advised = answer.reason === "cross_task_history";
      const valid = !advised || (answer.action === "single" && answer.split?.groups.length === 2);
      data.push({id,expected,advised,valid});
    }
    await probe("new-targets",true);
    await probe("reordered",true,rows,{writePaths:targets.slice().reverse()});
    await probe("lower-followup",true,[...rows,later]);
    await probe("other-project",false,rows,{},path.join(root,"other"));
    await probe("different-language",false,rows,{writePaths:["source.js","second.js"]});
    await probe("overlapping",false,rows,{writePaths:["a.ts","source.ts"]});
    await probe("sensitive",false,rows,{writePaths:["auth.ts","source.ts"]});
    await probe("different-scenario",false,rows,{taskScenario:"testing"});
    await probe("explicit",false,rows,{explicit:true});
    await probe("host",false,rows,{assignment:"host"});
    await probe("review",false,rows,{independentReview:true});
    await probe("estimate",false,rows,{estimates:{directMs:10,workerMs:4,coordinationMs:1}});
    await probe("evidence",false,rows,{comparison:{groups:[[0],[1]],pairs:[]}});
    await probe("coupled",false,rows,{keepTogether:[[0,1]]});
    await probe("complex",false,rows,{taskComplexity:"high"});
    await probe("off",false,rows,{},root,{...config,evolution:{...config.evolution,enabled:false}});
    await probe("transfer-off",false,rows,{},root,{...config,evolution:{...config.evolution,crossTask:false}});
    await probe("single-scope",false,rows.slice(0,3));
    await probe("duplicate-scope",false,repeated);
    await probe("missing-comparison",false,rows.slice(0,5));
    await probe("no-savings",false,mutate({usage:{totalTokens:20200}}));
    await probe("missing-usage",false,mutate({usage:{}}));
    await probe("mixed-model",false,mutate({model:"other"}));
    await probe("drift",false,mutate({scopeResult:"drift"}));
    await probe("failure",false,mutate({status:"failed"}));
    await probe("negative",false,mutate({feedback:{rating:"negative",tags:[]}}));
    await probe("expired",false,mutate({recordedAt:new Date(now-31*86400000).toISOString()}));
    await probe("later-regression",false,[...rows,{...later,usage:{totalTokens:20201}}]);
    await probe("later-retry",false,[...rows,{...later,attempt:2}]);
    return {version:SUBMUX_VERSION, expected:data.filter(x=>x.expected).length,
      hits:data.filter(x=>x.advised&&x.expected&&x.valid).length, controls:data.filter(x=>!x.expected).length,
      falsePositives:data.filter(x=>!x.expected&&x.advised).length, cases:data};
  } finally {
    await ledger.close();
    fs.rmSync(root,{recursive:true,force:true});
  }
}
