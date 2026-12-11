import type {
  AgentClientAction,
  AgentToolCallLog,
  ApkAnalysisReport,
  ApkDexClassInfo,
  AuditFinding,
  DestinationId,
  ProjectAuditReport,
} from '../types/workstation';

export interface LocalReverseEngineerResult {
  reply: string;
  engineLabel: string;
  toolCalls: AgentToolCallLog[];
  workflowStages: string[];
  clientActions: AgentClientAction[];
}

export interface LocalAppControlContext {
  availableApks: string[];
  activeApk: string | null;
  recentToolHistory?: { toolName: string; args: Record<string, unknown>; summary: string; timestamp: string }[];
}

const SCREEN_ALIASES: { pattern: RegExp; destination: DestinationId; label: string }[] = [
  { pattern: /\b(apk\s*explorer|explorer)\b/i, destination: 'apk-explorer', label: 'APK Explorer' },
  { pattern: /\b(apk\s*workshop|apk\s*studio|workshop)\b/i, destination: 'apk-workshop', label: 'APK Workshop' },
  { pattern: /\b(file\s*manager|files)\b/i, destination: 'files', label: 'File Manager' },
  { pattern: /\b(code\s*studio|editor)\b/i, destination: 'code', label: 'Code Studio' },
  { pattern: /\b(settings|preferences)\b/i, destination: 'settings', label: 'Settings' },
  { pattern: /\b(terminal|shell)\b/i, destination: 'terminal', label: 'Terminal' },
  { pattern: /\b(build\s*center|build)\b/i, destination: 'build', label: 'Build Center' },
  { pattern: /\b(archive\s*manager|archives?)\b/i, destination: 'archive', label: 'Archive Manager' },
  { pattern: /\b(live\s*project\s*lab|lab)\b/i, destination: 'lab', label: 'Live Project Lab' },
  { pattern: /\b(google\s*drive|drive)\b/i, destination: 'drive', label: 'Google Drive' },
  { pattern: /\b(github|git\s*repos?|git)\b/i, destination: 'git', label: 'GitHub & Git' },
  { pattern: /\b(gmail|email|mail)\b/i, destination: 'gmail', label: 'Gmail' },
  { pattern: /\b(home|dashboard)\b/i, destination: 'home', label: 'Home' },
];

export function tryRunLocalAppControlOrRecall(
  prompt: string,
  ctx: LocalAppControlContext,
): LocalReverseEngineerResult | null {
  const q = prompt.trim();
  const start = Date.now();

  // 1. Recall previous tool history
  if (/\b(recall|tool\s*history|previous\s*tools?|what\s+tools?\s+(?:did|ran)|last\s+tools?)\b/i.test(q)) {
    const history = (ctx.recentToolHistory ?? []).slice(-20).reverse();
    const lines = [
      `Tool Recall History (${history.length} recent call${history.length === 1 ? '' : 's'}):`,
      ...(history.length > 0
        ? history.map(
            (h, i) =>
              `${i + 1}. ${h.toolName}(${JSON.stringify(h.args)}) → ${h.summary} [${new Date(h.timestamp).toLocaleTimeString()}]`,
          )
        : ['- No tool calls recorded yet in this session.']),
    ];
    return {
      reply: lines.join('\n'),
      engineLabel: 'On-Device Reverse Engineer (Local)',
      toolCalls: [
        {
          id: `local_tc_recall_${start}`,
          toolName: 'recall_tool_history',
          args: { limit: 20 },
          status: 'ok',
          summary: `Recalled ${history.length} tool execution(s)`,
          durationMs: Math.max(1, Date.now() - start),
        },
      ],
      workflowStages: ['Recall Tool Memory'],
      clientActions: [],
    };
  }

  // 2. Theme switching
  const themeMatch = q.match(/\b(?:switch|set|change)\s+(?:to\s+)?(dark|light|system)(?:\s+mode|\s+theme)?\b/i);
  if (themeMatch) {
    const theme = themeMatch[1].toLowerCase() as 'dark' | 'light' | 'system';
    const action: AgentClientAction = { type: 'set_theme', theme, label: `Switch theme to ${theme}` };
    return {
      reply: `Switched app appearance theme to "${theme}".`,
      engineLabel: 'On-Device Reverse Engineer (Local)',
      toolCalls: [
        {
          id: `local_tc_theme_${start}`,
          toolName: 'set_app_theme',
          args: { theme },
          status: 'ok',
          summary: `Switched theme to ${theme}`,
          durationMs: Math.max(1, Date.now() - start),
        },
      ],
      workflowStages: ['Control App UI'],
      clientActions: [action],
    };
  }

  // 3. List all loaded/uploaded APKs
  if (/^(?:list|show)\s+(?:all\s+)?apks?\b/i.test(q) && !/\b(entries|files?\s+inside|contents?)\b/i.test(q)) {
    const apks = ctx.availableApks;
    return {
      reply: [
        `Loaded & Synced APKs (${apks.length}):`,
        ...(apks.length > 0
          ? apks.map((p, idx) => `${idx + 1}. ${p}${p === ctx.activeApk ? ' [ACTIVE]' : ''}`)
          : ['- No APKs uploaded yet. Open APK Workshop or File Manager to import an APK.']),
      ].join('\n'),
      engineLabel: 'On-Device Reverse Engineer (Local)',
      toolCalls: [
        {
          id: `local_tc_list_apks_${start}`,
          toolName: 'list_apks',
          args: {},
          status: 'ok',
          summary: `Found ${apks.length} APK(s)`,
          durationMs: Math.max(1, Date.now() - start),
        },
      ],
      workflowStages: ['Inspect Workspace APKs'],
      clientActions: [],
    };
  }

  // 4. Open screen / APK Workshop / APK Explorer
  if (/^(?:open|go\s+to|navigate\s+to|switch\s+to|launch)\s+/i.test(q)) {
    for (const item of SCREEN_ALIASES) {
      if (item.pattern.test(q)) {
        if ((item.destination === 'apk-workshop' || item.destination === 'apk-explorer') && ctx.activeApk) {
          const mode = item.destination === 'apk-explorer' ? 'explorer' : 'workshop';
          const action: AgentClientAction = {
            type: 'open_apk',
            apkPath: ctx.activeApk,
            mode,
            label: `Open ${ctx.activeApk.split('/').pop()} in ${item.label}`,
          };
          return {
            reply: `Opening ${ctx.activeApk} in ${item.label}.`,
            engineLabel: 'On-Device Reverse Engineer (Local)',
            toolCalls: [
              {
                id: `local_tc_open_apk_${start}`,
                toolName: 'open_apk_in_studio',
                args: { apkPath: ctx.activeApk, mode },
                status: 'ok',
                summary: `Opened ${ctx.activeApk} in ${item.label}`,
                durationMs: Math.max(1, Date.now() - start),
              },
            ],
            workflowStages: ['Control App UI'],
            clientActions: [action],
          };
        }
        const action: AgentClientAction = {
          type: 'navigate',
          destination: item.destination,
          label: `Open ${item.label}`,
        };
        return {
          reply: `Navigating to ${item.label}.`,
          engineLabel: 'On-Device Reverse Engineer (Local)',
          toolCalls: [
            {
              id: `local_tc_nav_${start}`,
              toolName: 'control_app_navigate',
              args: { destination: item.destination },
              status: 'ok',
              summary: `Navigated to ${item.label}`,
              durationMs: Math.max(1, Date.now() - start),
            },
          ],
          workflowStages: ['Control App UI'],
          clientActions: [action],
        };
      }
    }
  }

  return null;
}

const HIGH_RISK_PERMISSIONS = new Set([
  'android.permission.SYSTEM_ALERT_WINDOW',
  'android.permission.REQUEST_INSTALL_PACKAGES',
  'android.permission.WRITE_SETTINGS',
  'android.permission.BIND_ACCESSIBILITY_SERVICE',
  'android.permission.BIND_DEVICE_ADMIN',
  'android.permission.RECEIVE_SMS',
  'android.permission.READ_SMS',
  'android.permission.SEND_SMS',
  'android.permission.READ_CALL_LOG',
  'android.permission.PROCESS_OUTGOING_CALLS',
  'android.permission.MANAGE_EXTERNAL_STORAGE',
  'android.permission.QUERY_ALL_PACKAGES',
]);

const DANGEROUS_PERMISSIONS = new Set([
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.WRITE_EXTERNAL_STORAGE',
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_BACKGROUND_LOCATION',
  'android.permission.READ_CONTACTS',
  'android.permission.WRITE_CONTACTS',
  'android.permission.READ_PHONE_STATE',
  'android.permission.READ_PHONE_NUMBERS',
  'android.permission.CALL_PHONE',
  'android.permission.GET_ACCOUNTS',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.READ_MEDIA_IMAGES',
  'android.permission.READ_MEDIA_VIDEO',
  'android.permission.READ_MEDIA_AUDIO',
]);

const URL_REGEX = /https?:\/\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=%-]{6,180}/g;
const SECRET_HINT_REGEX =
  /(AIza[0-9A-Za-z\-_]{20,}|sk_live_[0-9a-zA-Z]{16,}|ghp_[0-9A-Za-z]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9\-._~+/]+=*)/g;

function shortPerm(perm: string): string {
  return perm.replace(/^android\.permission\./, '');
}

function collectAllDexClasses(report: ApkAnalysisReport): { dexName: string; cls: ApkDexClassInfo }[] {
  const out: { dexName: string; cls: ApkDexClassInfo }[] = [];
  for (const dex of report.dexFiles) {
    for (const cls of dex.classes) {
      out.push({ dexName: dex.name, cls });
    }
  }
  return out;
}

function collectAllStrings(report: ApkAnalysisReport): string[] {
  const seen = new Set<string>();
  for (const dex of report.dexFiles) {
    for (const s of dex.strings) {
      if (s && s.length >= 4 && s.length <= 240) {
        seen.add(s);
        if (seen.size >= 4000) break;
      }
    }
    for (const cls of dex.classes) {
      for (const s of cls.referencedStrings) {
        if (s && s.length >= 4 && s.length <= 240) {
          seen.add(s);
        }
      }
    }
  }
  for (const res of report.resources) {
    if (res.value && res.value.length >= 4 && res.value.length <= 240) {
      seen.add(res.value);
    }
  }
  return Array.from(seen);
}

export function extractEndpointsAndSecrets(report: ApkAnalysisReport): {
  httpsUrls: string[];
  cleartextUrls: string[];
  potentialSecrets: string[];
} {
  const allStrings = collectAllStrings(report);
  const httpsSet = new Set<string>();
  const httpSet = new Set<string>();
  const secretSet = new Set<string>();

  for (const str of allStrings) {
    const urls = str.match(URL_REGEX);
    if (urls) {
      for (const u of urls) {
        if (/schemas\.android\.com|www\.w3\.org|xml\.org|apache\.org\/licenses/i.test(u)) continue;
        if (u.startsWith('http://')) {
          if (!/^http:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)/i.test(u)) {
            httpSet.add(u);
          }
        } else {
          httpsSet.add(u);
        }
      }
    }
    const secrets = str.match(SECRET_HINT_REGEX);
    if (secrets) {
      for (const sec of secrets) {
        const masked = sec.length > 14 ? `${sec.slice(0, 8)}...${sec.slice(-4)}` : sec;
        secretSet.add(masked);
      }
    }
  }

  return {
    httpsUrls: Array.from(httpsSet).slice(0, 25),
    cleartextUrls: Array.from(httpSet).slice(0, 15),
    potentialSecrets: Array.from(secretSet).slice(0, 10),
  };
}

export function buildLocalApkAuditReport(report: ApkAnalysisReport): ProjectAuditReport {
  const findings: AuditFinding[] = [];
  const manifest = report.manifest;
  const manifestXml = manifest.rawDecodedXml || '';

  if (manifest.debuggable || /android:debuggable\s*=\s*"true"/i.test(manifestXml)) {
    findings.push({
      id: 'local_apk_debuggable',
      severity: 'Critical',
      category: 'Manifest Security',
      filePath: `${report.originalPath}::AndroidManifest.xml`,
      line: null,
      title: 'Application is marked android:debuggable="true"',
      evidence: 'AndroidManifest.xml declares debuggable=true',
      rootCause: 'Debuggable APKs allow runtime attachment via JDWP/ADB, memory inspection, and arbitrary code execution in the app sandbox.',
      recommendedFix: 'Set android:debuggable="false" in release buildTypes and verify before signing.',
    });
  }

  if (/android:usesCleartextTraffic\s*=\s*"true"/i.test(manifestXml)) {
    findings.push({
      id: 'local_apk_cleartext_flag',
      severity: 'High',
      category: 'Network Security',
      filePath: `${report.originalPath}::AndroidManifest.xml`,
      line: null,
      title: 'Cleartext HTTP traffic globally permitted',
      evidence: 'android:usesCleartextTraffic="true" found in AndroidManifest.xml',
      rootCause: 'Allowing cleartext HTTP exposes API tokens, session cookies, and user payloads to MITM interception on untrusted networks.',
      recommendedFix: 'Set android:usesCleartextTraffic="false" and enforce HTTPS via res/xml/network_security_config.xml.',
    });
  }

  if (/android:allowBackup\s*=\s*"true"/i.test(manifestXml)) {
    findings.push({
      id: 'local_apk_allow_backup',
      severity: 'Medium',
      category: 'Data Storage',
      filePath: `${report.originalPath}::AndroidManifest.xml`,
      line: null,
      title: 'Android Auto Backup / ADB backup is enabled',
      evidence: 'android:allowBackup="true" in AndroidManifest.xml',
      rootCause: 'SharedPreferences, local SQLite databases, and cached credentials may be extracted via backup mechanisms if not excluded.',
      recommendedFix: 'Set android:allowBackup="false" or configure strict dataExtractionRules/fullBackupContent exclusions.',
    });
  }

  const highRiskPerms = manifest.permissions.filter((p) => HIGH_RISK_PERMISSIONS.has(p));
  if (highRiskPerms.length > 0) {
    findings.push({
      id: 'local_apk_high_risk_perms',
      severity: 'High',
      category: 'Permissions',
      filePath: `${report.originalPath}::AndroidManifest.xml`,
      line: null,
      title: `${highRiskPerms.length} privileged / high-impact permission(s) requested`,
      evidence: highRiskPerms.map(shortPerm).join(', '),
      rootCause: 'High-impact permissions expand privilege surface (overlay attacks, package installation, SMS/storage/accessibility access).',
      recommendedFix: 'Audit whether every privileged permission is strictly required and remove unused <uses-permission> declarations.',
    });
  }

  const dangerousPerms = manifest.permissions.filter((p) => DANGEROUS_PERMISSIONS.has(p));
  if (dangerousPerms.length >= 4) {
    findings.push({
      id: 'local_apk_dangerous_perms',
      severity: 'Medium',
      category: 'Permissions',
      filePath: `${report.originalPath}::AndroidManifest.xml`,
      line: null,
      title: `Broad dangerous runtime permission footprint (${dangerousPerms.length})`,
      evidence: dangerousPerms.slice(0, 8).map(shortPerm).join(', '),
      rootCause: 'Requesting many runtime permissions increases privacy exposure and Play Store policy scrutiny.',
      recommendedFix: 'Apply least-privilege scoping (e.g., Photo Picker instead of broad storage permissions).',
    });
  }

  const exportedNonLaunchers = manifest.activities.filter((a) => a.exported && !a.isLauncher);
  if (exportedNonLaunchers.length > 0) {
    findings.push({
      id: 'local_apk_exported_activities',
      severity: exportedNonLaunchers.length >= 4 ? 'High' : 'Medium',
      category: 'Attack Surface',
      filePath: `${report.originalPath}::AndroidManifest.xml`,
      line: null,
      title: `${exportedNonLaunchers.length} non-launcher exported Activity component(s)`,
      evidence: exportedNonLaunchers
        .slice(0, 6)
        .map((a) => a.name)
        .join(', '),
      rootCause: 'Exported activities can be launched with attacker-crafted Intents/extras by any third-party app on the device.',
      recommendedFix: 'Set android:exported="false" for internal screens or validate all incoming Intent extras and caller permissions.',
    });
  }

  if (manifest.providers.length > 0) {
    findings.push({
      id: 'local_apk_providers',
      severity: 'Low',
      category: 'Attack Surface',
      filePath: `${report.originalPath}::AndroidManifest.xml`,
      line: null,
      title: `${manifest.providers.length} ContentProvider(s) registered`,
      evidence: manifest.providers.slice(0, 5).join(', '),
      rootCause: 'Misconfigured ContentProviders can allow SQL injection or unauthorized file path traversal via openFile().',
      recommendedFix: 'Confirm non-public providers set android:exported="false" and restrict FileProvider <paths> cleanly.',
    });
  }

  const targetSdk = Number.parseInt(manifest.targetSdkVersion, 10);
  if (Number.isFinite(targetSdk) && targetSdk > 0 && targetSdk < 33) {
    findings.push({
      id: 'local_apk_old_target_sdk',
      severity: 'Medium',
      category: 'Platform Hardening',
      filePath: `${report.originalPath}::AndroidManifest.xml`,
      line: null,
      title: `Outdated targetSdkVersion (${targetSdk})`,
      evidence: `targetSdkVersion="${manifest.targetSdkVersion}", minSdkVersion="${manifest.minSdkVersion}"`,
      rootCause: 'Targeting older Android API levels opts out of modern runtime security protections (explicit exported enforcement, scoped storage, pending intent mutability).',
      recommendedFix: 'Raise targetSdkVersion to 34+ and test component exports and runtime permissions.',
    });
  }

  if (!report.certificate.present) {
    findings.push({
      id: 'local_apk_unsigned',
      severity: 'High',
      category: 'Code Signing',
      filePath: `${report.originalPath}::META-INF/`,
      line: null,
      title: 'No APK signature block or META-INF certificate detected',
      evidence: report.certificate.note || 'Certificate absent',
      rootCause: 'Unsigned APKs cannot be installed on Android devices without re-signing and provide no tamper verification.',
      recommendedFix: 'Sign with apksigner using v2/v3 APK Signature Scheme before distribution.',
    });
  } else if (/v1\b/i.test(report.certificate.signatureScheme) && !/v2|v3/i.test(report.certificate.signatureScheme)) {
    findings.push({
      id: 'local_apk_v1_only_sig',
      severity: 'Medium',
      category: 'Code Signing',
      filePath: `${report.originalPath}::${report.certificate.signerEntry ?? 'META-INF/'}`,
      line: null,
      title: 'Legacy JAR v1-only APK signature detected',
      evidence: `Signature scheme: ${report.certificate.signatureScheme}`,
      rootCause: 'v1 JAR signatures do not protect full ZIP metadata against Janus-style tampering on older Android versions.',
      recommendedFix: 'Re-sign with apksigner enabling both APK Signature Scheme v2 and v3.',
    });
  }

  const { cleartextUrls, potentialSecrets } = extractEndpointsAndSecrets(report);
  if (cleartextUrls.length > 0) {
    findings.push({
      id: 'local_apk_cleartext_urls',
      severity: 'Medium',
      category: 'Network Security',
      filePath: `${report.originalPath}::classes.dex`,
      line: null,
      title: `${cleartextUrls.length} cleartext HTTP URL(s) found in APK strings`,
      evidence: cleartextUrls.slice(0, 4).join(', '),
      rootCause: 'Hardcoded http:// endpoints transmit traffic unencrypted unless upgraded to HTTPS.',
      recommendedFix: 'Migrate all external API and media URLs to https:// with TLS certificate validation.',
    });
  }

  if (potentialSecrets.length > 0) {
    findings.push({
      id: 'local_apk_hardcoded_tokens',
      severity: 'High',
      category: 'Secrets & Credentials',
      filePath: `${report.originalPath}::classes.dex`,
      line: null,
      title: `${potentialSecrets.length} potential hardcoded API key / token pattern(s) detected`,
      evidence: potentialSecrets.slice(0, 4).join(', '),
      rootCause: 'Embedded keys in DEX/ARSC strings can be extracted trivially by anyone decompiling the APK.',
      recommendedFix: 'Move private credentials to a backend service and rotate any exposed keys.',
    });
  }

  if (report.nativeLibraries.length > 0 && !report.architectures.includes('arm64-v8a')) {
    findings.push({
      id: 'local_apk_missing_arm64',
      severity: 'Low',
      category: 'Compatibility',
      filePath: `${report.originalPath}::lib/`,
      line: null,
      title: 'Native libraries present without arm64-v8a ABI',
      evidence: `Detected ABIs: ${report.architectures.join(', ') || 'none'} (${report.nativeLibraries.length} .so files)`,
      rootCause: 'Modern 64-bit-only Android devices and Play Store require arm64-v8a native binaries.',
      recommendedFix: 'Compile native NDK libraries for arm64-v8a alongside armeabi-v7a.',
    });
  }

  const totalClasses = report.dexFiles.reduce((acc, d) => acc + d.classes.length, 0);
  const summary =
    `On-device static analysis of ${report.fileName} (${manifest.packageName || 'unknown package'} v${manifest.versionName || '?'}) ` +
    `scanned ${report.entries.length} archive entries, ${report.dexFiles.length} DEX file(s) (${totalClasses} classes), ` +
    `${manifest.permissions.length} permission(s), ${manifest.activities.length} activit(ies), and ${report.nativeLibraries.length} native library file(s). ` +
    `Found ${findings.length} evidence-backed security/architecture item(s).`;

  return {
    id: `local_audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    targetPath: report.originalPath,
    createdAt: new Date().toISOString(),
    modelUsed: 'on-device-static-analyzer',
    summary,
    findings,
    filesScanned: report.entries.length,
  };
}

function summarizePackageClusters(classes: { dexName: string; cls: ApkDexClassInfo }[]): string[] {
  const counts = new Map<string, number>();
  for (const { cls } of classes) {
    const parts = (cls.packageName || '(default)').split('.');
    const prefix = parts.slice(0, 3).join('.');
    counts.set(prefix, (counts.get(prefix) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([pkg, count]) => `- ${pkg} (${count} class${count === 1 ? '' : 'es'})`);
}

function findMatchingClasses(report: ApkAnalysisReport, query: string): { dexName: string; cls: ApkDexClassInfo }[] {
  const tokens = query
    .replace(/['"`]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !/^(decompile|inspect|show|class|smali|java|pseudo|reverse|engineer|find|search|the|for|and|from|inside|apk|in|of|me|this|that|all|code)$/i.test(t));

  if (tokens.length === 0) return [];
  const all = collectAllDexClasses(report);
  const scored: { item: { dexName: string; cls: ApkDexClassInfo }; score: number }[] = [];

  for (const item of all) {
    const lcClass = item.cls.className.toLowerCase();
    const lcSimple = lcClass.split('.').pop() || lcClass;
    let score = 0;
    for (const tok of tokens) {
      const lt = tok.toLowerCase();
      if (lcSimple === lt || lcClass === lt) score += 10;
      else if (lcClass.includes(lt)) score += 4;
      else if (item.cls.methods.some((m) => m.name.toLowerCase().includes(lt))) score += 2;
    }
    if (score > 0) scored.push({ item, score });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((s) => s.item);
}

export function runOnDeviceApkReverseEngineer(
  prompt: string,
  report: ApkAnalysisReport,
): LocalReverseEngineerResult {
  const start = Date.now();
  const q = prompt.trim();
  const lc = q.toLowerCase();
  const toolCalls: AgentToolCallLog[] = [];
  const manifest = report.manifest;
  const allClasses = collectAllDexClasses(report);
  const totalMethods = report.dexFiles.reduce((acc, d) => acc + d.methodCount, 0);

  toolCalls.push({
    id: `local_tc_1_${start}`,
    toolName: 'local_analyze_apk',
    args: { apkPath: report.originalPath },
    status: 'ok',
    summary: `Loaded ${report.fileName} (${report.entries.length} entries, ${report.dexFiles.length} DEX, ${allClasses.length} classes)`,
    durationMs: Math.max(1, Date.now() - start),
  });

  // 1. Targeted class decompilation (Smali + pseudo-Java)
  const wantsDecompile = /\b(decompile|smali|pseudo[- ]?java|bytecode|methods?\s+of|class\s+[a-z0-9_$.]+)\b/i.test(q);
  if (wantsDecompile) {
    const tClass = Date.now();
    const matched = findMatchingClasses(report, q);
    toolCalls.push({
      id: `local_tc_dex_${tClass}`,
      toolName: 'local_decompile_dex_class',
      args: { query: q },
      status: 'ok',
      summary: matched.length > 0 ? `Matched ${matched.length} DEX class(es)` : 'Listed top DEX classes',
      durationMs: Math.max(1, Date.now() - tClass),
    });

    if (matched.length > 0) {
      const top = matched[0];
      const lines = [
        `On-Device DEX Reconstruction — ${top.cls.className} (${top.dexName})`,
        `Superclass: ${top.cls.superClass || 'java.lang.Object'}`,
        `Methods (${top.cls.methods.length}): ${top.cls.methods.slice(0, 12).map((m) => m.name).join(', ') || 'none parsed'}`,
        `Fields (${top.cls.fields.length}): ${top.cls.fields.slice(0, 10).map((f) => `${f.type} ${f.name}`).join(', ') || 'none parsed'}`,
        '',
        '--- Reconstructed Pseudo-Java ---',
        top.cls.reconstructedPseudoJava || '(No pseudo-Java reconstruction available for this class)',
        '',
        '--- Reconstructed Smali ---',
        top.cls.reconstructedSmali || '(No Smali reconstruction available for this class)',
      ];
      if (matched.length > 1) {
        lines.push('', `Other matching classes: ${matched.slice(1).map((m) => m.cls.className).join(', ')}`);
      }
      return {
        reply: lines.join('\n'),
        engineLabel: 'On-Device Reverse Engineer (Local)',
        toolCalls,
        workflowStages: ['Decode APK (Local)', 'Resolve DEX Class', 'Reconstruct Pseudo-Java & Smali'],
        clientActions: [],
      };
    }
  }

  // 1b. List internal files/entries inside the APK
  if (/\b(list\s+(?:all\s+)?(?:apk\s+)?(?:files|entries)|all\s+files\s+in|apk\s+files|archive\s+entries)\b/i.test(lc)) {
    const tEntries = Date.now();
    const filterMatch = q.match(/(?:filter|matching|under|in)\s+([a-zA-Z0-9_./-]+)/i);
    const filterStr = filterMatch?.[1] && !/^(apk|the|this|all)$/i.test(filterMatch[1]) ? filterMatch[1].toLowerCase() : '';
    const entries = filterStr
      ? report.entries.filter((e) => e.path.toLowerCase().includes(filterStr))
      : report.entries;
    toolCalls.push({
      id: `local_tc_entries_${tEntries}`,
      toolName: 'list_apk_entries',
      args: { apkPath: report.originalPath, filter: filterStr || undefined },
      status: 'ok',
      summary: `Listed ${Math.min(entries.length, 100)}/${entries.length} internal APK file(s)`,
      durationMs: Math.max(1, Date.now() - tEntries),
    });
    return {
      reply: [
        `Internal Files in ${report.fileName} (${entries.length} ${filterStr ? `matching "${filterStr}"` : 'total'}):`,
        ...entries.slice(0, 100).map((e) => `- ${e.path}${e.isDirectory ? '/' : ` (${e.size} B)`}`),
        entries.length > 100 ? `\n... and ${entries.length - 100} more file(s). Use "search <keyword>" to narrow down.` : '',
      ].join('\n'),
      engineLabel: 'On-Device Reverse Engineer (Local)',
      toolCalls,
      workflowStages: ['Decode APK (Local)', 'List Archive Entries'],
      clientActions: [],
    };
  }

  // 2. Explicit Search / Find / Strings / Endpoints / Secrets
  const searchMatch = q.match(/^(?:search|find|grep)\s+(?:for\s+)?(.+)$/i);
  if (searchMatch || /\b(endpoints?|urls?|api\s+urls?|secrets?|hardcoded|strings?)\b/i.test(lc)) {
    const tSearch = Date.now();
    const { httpsUrls, cleartextUrls, potentialSecrets } = extractEndpointsAndSecrets(report);

    if (searchMatch) {
      const term = searchMatch[1].trim().replace(/^["']|["']$/g, '');
      const lTerm = term.toLowerCase();
      const matchingClasses = allClasses
        .filter(
          ({ cls }) =>
            cls.className.toLowerCase().includes(lTerm) ||
            cls.methods.some((m) => m.name.toLowerCase().includes(lTerm)),
        )
        .slice(0, 15);
      const matchingStrings = collectAllStrings(report)
        .filter((s) => s.toLowerCase().includes(lTerm))
        .slice(0, 20);
      const matchingEntries = report.entries
        .filter((e) => e.path.toLowerCase().includes(lTerm))
        .slice(0, 15);

      toolCalls.push({
        id: `local_tc_search_${tSearch}`,
        toolName: 'local_search_apk',
        args: { term },
        status: 'ok',
        summary: `${matchingClasses.length} classes, ${matchingStrings.length} strings, ${matchingEntries.length} files`,
        durationMs: Math.max(1, Date.now() - tSearch),
      });

      const lines = [
        `On-Device APK Search for "${term}" in ${report.fileName}:`,
        '',
        `Matching DEX Classes (${matchingClasses.length}):`,
        ...(matchingClasses.length > 0
          ? matchingClasses.map(({ dexName, cls }) => `- [${dexName}] ${cls.className} (${cls.methods.length} methods)`)
          : ['- None']),
        '',
        `Matching Strings & Resources (${matchingStrings.length}):`,
        ...(matchingStrings.length > 0 ? matchingStrings.map((s) => `- ${s}`) : ['- None']),
        '',
        `Matching Archive Entries (${matchingEntries.length}):`,
        ...(matchingEntries.length > 0 ? matchingEntries.map((e) => `- ${e.path} (${e.size} B)`) : ['- None']),
        '',
        'Tip: Ask "decompile <ClassName>" to inspect pseudo-Java & Smali for any class above.',
      ];

      return {
        reply: lines.join('\n'),
        engineLabel: 'On-Device Reverse Engineer (Local)',
        toolCalls,
        workflowStages: ['Decode APK (Local)', 'Index Strings & DEX', 'Report Matches'],
        clientActions: [],
      };
    }

    toolCalls.push({
      id: `local_tc_endpoints_${tSearch}`,
      toolName: 'local_extract_endpoints',
      args: { apkPath: report.originalPath },
      status: 'ok',
      summary: `${httpsUrls.length} HTTPS, ${cleartextUrls.length} HTTP, ${potentialSecrets.length} token hint(s)`,
      durationMs: Math.max(1, Date.now() - tSearch),
    });

    const lines = [
      `On-Device Endpoint & String Extraction — ${report.fileName}`,
      '',
      `HTTPS Endpoints (${httpsUrls.length}):`,
      ...(httpsUrls.length > 0 ? httpsUrls.map((u) => `- ${u}`) : ['- No external HTTPS URLs extracted from sampled DEX/ARSC strings.']),
      '',
      `Cleartext HTTP URLs (${cleartextUrls.length}):`,
      ...(cleartextUrls.length > 0 ? cleartextUrls.map((u) => `- ${u}`) : ['- None detected.']),
      '',
      `Potential Token / Key Patterns (${potentialSecrets.length}):`,
      ...(potentialSecrets.length > 0 ? potentialSecrets.map((s) => `- ${s}`) : ['- None detected.']),
    ];

    return {
      reply: lines.join('\n'),
      engineLabel: 'On-Device Reverse Engineer (Local)',
      toolCalls,
      workflowStages: ['Scan DEX Strings (Local)', 'Extract Endpoints & Tokens'],
      clientActions: [],
    };
  }

  // 3. Manifest-focused query
  if (/\b(manifest|androidmanifest|raw\s+xml)\b/i.test(lc) && !/\b(reverse\s+engineer|summary|security|audit|full)\b/i.test(lc)) {
    const xmlPreview = (manifest.rawDecodedXml || '').slice(0, 3500);
    toolCalls.push({
      id: `local_tc_manifest_${Date.now()}`,
      toolName: 'local_inspect_manifest',
      args: { apkPath: report.originalPath },
      status: 'ok',
      summary: `Decoded ${manifest.sourceKind} (${manifest.packageName})`,
      durationMs: 2,
    });
    return {
      reply: [
        `Decoded AndroidManifest.xml — ${manifest.packageName} (v${manifest.versionName} / code ${manifest.versionCode})`,
        `SDK: minSdk ${manifest.minSdkVersion || '?'} → targetSdk ${manifest.targetSdkVersion || '?'} | Debuggable: ${manifest.debuggable ? 'YES' : 'No'}`,
        `Components: ${manifest.activities.length} activities (${manifest.activities.filter((a) => a.exported).length} exported), ${manifest.services.length} services, ${manifest.receivers.length} receivers, ${manifest.providers.length} providers`,
        '',
        xmlPreview || '(No raw decoded XML available)',
        manifest.rawDecodedXml.length > 3500 ? `\n... (truncated, ${manifest.rawDecodedXml.length} chars total — open APK Explorer for full XML)` : '',
      ].join('\n'),
      engineLabel: 'On-Device Reverse Engineer (Local)',
      toolCalls,
      workflowStages: ['Decode AXML Manifest (Local)', 'Summarize Components'],
      clientActions: [],
    };
  }

  // 4. Layouts / UI Screens query
  if (/\b(layouts?|screens?|ui\s+hierarchy|views?)\b/i.test(lc) && !/\b(reverse\s+engineer|full|summary|audit)\b/i.test(lc)) {
    toolCalls.push({
      id: `local_tc_layouts_${Date.now()}`,
      toolName: 'local_inspect_layouts',
      args: { apkPath: report.originalPath },
      status: 'ok',
      summary: `${report.layouts.length} decoded layout screen(s)`,
      durationMs: 2,
    });
    const lines = [
      `Decoded UI Layouts in ${report.fileName} (${report.layouts.length} screen(s)):`,
      ...(report.layouts.length > 0
        ? report.layouts.slice(0, 20).map(
            (l) => `- ${l.screenName} (${l.layoutFile})${l.linkedActivity ? ` → ${l.linkedActivity}` : ''}`,
          )
        : ['- No binary XML layouts decoded (APK may use Flutter/Unity/React Native or obfuscated res/ paths).']),
    ];
    return {
      reply: lines.join('\n'),
      engineLabel: 'On-Device Reverse Engineer (Local)',
      toolCalls,
      workflowStages: ['Decode Layout XMLs (Local)', 'Map Activities'],
      clientActions: [],
    };
  }

  // 5. Full Reverse-Engineering Architecture & Security Report (Default / Permissions / Audit / Overview)
  const tAudit = Date.now();
  const audit = buildLocalApkAuditReport(report);
  const { httpsUrls, cleartextUrls } = extractEndpointsAndSecrets(report);
  const clusters = summarizePackageClusters(allClasses);
  const exportedActivities = manifest.activities.filter((a) => a.exported);
  const highPerms = manifest.permissions.filter((p) => HIGH_RISK_PERMISSIONS.has(p));
  const dangerousPerms = manifest.permissions.filter((p) => DANGEROUS_PERMISSIONS.has(p));

  toolCalls.push({
    id: `local_tc_audit_${tAudit}`,
    toolName: 'local_security_audit',
    args: { apkPath: report.originalPath },
    status: 'ok',
    summary: `${audit.findings.length} finding(s), ${exportedActivities.length} exported activit(ies), ${httpsUrls.length} URL(s)`,
    durationMs: Math.max(1, Date.now() - tAudit),
  });

  const sections: string[] = [
    `# On-Device APK Reverse Engineering Report — ${report.fileName}`,
    '',
    '## 1. Identity & Build Metadata',
    `- Package: ${manifest.packageName || 'Unknown'} (${manifest.appLabel || 'No label'})`,
    `- Version: ${manifest.versionName || '?'} (versionCode ${manifest.versionCode || '?'})`,
    `- SDK Range: minSdk ${manifest.minSdkVersion || '?'} → targetSdk ${manifest.targetSdkVersion || '?'}`,
    `- Signing: ${report.certificate.present ? `${report.certificate.signatureScheme} (${report.certificate.signerEntry ?? 'present'})` : 'Unsigned / missing META-INF'}`,
    `- Flags: Debuggable=${manifest.debuggable ? 'TRUE (Risk)' : 'false'} | Obfuscation=${report.obfuscationDetected ? 'Detected' : 'Not detected'}`,
    `- Archive: ${report.entries.length} entries | ${report.dexFiles.length} DEX file(s) (${allClasses.length} decoded classes, ${totalMethods} methods) | ${report.layouts.length} layouts`,
    '',
    `## 2. Permissions (${manifest.permissions.length} total)`,
    `- High-Impact (${highPerms.length}): ${highPerms.length > 0 ? highPerms.map(shortPerm).join(', ') : 'None'}`,
    `- Dangerous Runtime (${dangerousPerms.length}): ${dangerousPerms.length > 0 ? dangerousPerms.map(shortPerm).join(', ') : 'None'}`,
    `- Other/Normal: ${Math.max(0, manifest.permissions.length - highPerms.length - dangerousPerms.length)}`,
    '',
    '## 3. Exported Components & Attack Surface',
    `- Activities: ${manifest.activities.length} total, ${exportedActivities.length} exported`,
    ...(exportedActivities.slice(0, 8).map((a) => `  • ${a.name}${a.isLauncher ? ' [LAUNCHER]' : ' [EXPORTED]'}`)),
    `- Services (${manifest.services.length}): ${manifest.services.slice(0, 6).join(', ') || 'None'}`,
    `- Receivers (${manifest.receivers.length}): ${manifest.receivers.slice(0, 6).join(', ') || 'None'}`,
    `- Providers (${manifest.providers.length}): ${manifest.providers.slice(0, 6).join(', ') || 'None'}`,
    '',
    '## 4. DEX Architecture & Native Code',
    `- Native ABIs: ${report.architectures.length > 0 ? report.architectures.join(', ') : 'None (pure DEX)'}`,
    `- Native Libraries (${report.nativeLibraries.length}): ${report.nativeLibraries.slice(0, 10).join(', ') || 'None'}`,
    '- Top DEX Package Clusters:',
    ...(clusters.length > 0 ? clusters : ['- No DEX class headers parsed.']),
    '',
    `## 5. Extracted Network Endpoints (${httpsUrls.length} HTTPS, ${cleartextUrls.length} HTTP)`,
    ...(httpsUrls.slice(0, 8).map((u) => `- ${u}`)),
    ...(cleartextUrls.slice(0, 4).map((u) => `- [CLEARTEXT] ${u}`)),
    ...(httpsUrls.length === 0 && cleartextUrls.length === 0 ? ['- No external URLs found in sampled strings.'] : []),
    '',
    `## 6. Security Findings (${audit.findings.length})`,
    ...(audit.findings.length > 0
      ? audit.findings.map(
          (f) => `- [${f.severity}] ${f.title}\n  Evidence: ${f.evidence}\n  Fix: ${f.recommendedFix}`,
        )
      : ['- No major static security issues detected in manifest, permissions, or sampled DEX strings.']),
    '',
    'Next local commands you can run instantly (0ms server wait):',
    '- "list apk files" — list all internal files/assets/libs inside the APK',
    '- "decompile <ClassName>" — reconstruct pseudo-Java & Smali',
    '- "search <keyword>" — search DEX classes, strings, resources & files',
    '- "manifest" / "endpoints" / "layouts" — inspect AXML, URLs & UI XML',
    '- "open apk workshop" / "open apk explorer" / "recall tools" — control app UI & tool memory',
  ];

  return {
    reply: sections.join('\n'),
    engineLabel: 'On-Device Reverse Engineer (Local)',
    toolCalls,
    workflowStages: ['Decode APK (Local)', 'Map Components & DEX', 'Extract Endpoints', 'Run Static Security Audit'],
    clientActions: [],
  };
}
