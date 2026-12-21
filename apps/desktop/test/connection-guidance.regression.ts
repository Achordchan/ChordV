import assert from "node:assert/strict";
import { canForceConnectGuidance, deriveGuidanceFromConnectFailure, readError } from "../src/lib/connectionGuidance";

function testPanelProvisioningPendingUsesActionableGuidance() {
  const message = readError("Panel client is queued but not confirmed yet: panel offline");
  assert.equal(message, "节点开通同步中，请稍后重试。");

  const guidance = deriveGuidanceFromConnectFailure(message, "node_fallback", "windows");
  assert.equal(guidance?.code, "node_provisioning_pending");
  assert.equal(guidance?.tone, "warning");
  assert.equal(guidance?.title, "节点开通同步中");
  assert.equal(guidance?.actionLabel, "稍后重试");
  assert.equal(guidance?.recommendedNodeId, "node_fallback");
}

function testForceConnectOnlyOffersForExternalConflicts() {
  for (const raw of ["external_vpn_conflict: 检测到系统中已有 VPN 正在运行（x），请先断开后再连接 ChordV。", "external_proxy_conflict: 检测到系统代理已由其他应用占用（x），请先关闭后再连接 ChordV。"]) {
    const guidance = deriveGuidanceFromConnectFailure(readError(raw), null, "macos");
    assert.ok(guidance && canForceConnectGuidance(guidance.code), `${raw} should offer force connect`);
  }
  const other = deriveGuidanceFromConnectFailure(readError("Panel client is queued but not confirmed yet: panel offline"), null, "windows");
  assert.ok(other && !canForceConnectGuidance(other.code), "unrelated failures must never offer force connect");
}

// 桌面内核实际报出的文字（lib.rs）必须落到对应分类，否则客户只能看到“暂时无法建立连接”。
function testDesktopRuntimeErrorsAreClassified() {
  const cases: Array<[string, string]> = [
    ["设置系统代理失败：reg 命令执行失败：[\"add\"]", "windows_proxy_failed"],
    ["本地代理端口启动失败", "windows_local_proxy_failed"],
    ["内核启动失败：exit code: 1\nxray log", "runtime_exited"]
  ];
  for (const [raw, code] of cases) {
    const guidance = deriveGuidanceFromConnectFailure(readError(raw), null, "windows");
    assert.equal(guidance?.code, code, raw);
  }
}

function main() {
  testPanelProvisioningPendingUsesActionableGuidance();
  testForceConnectOnlyOffersForExternalConflicts();
  testDesktopRuntimeErrorsAreClassified();
  console.log("desktop connection guidance regression checks passed");
}

main();
