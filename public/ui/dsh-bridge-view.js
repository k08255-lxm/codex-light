// Standalone DSH MCP bridge component updater (local only, mounted in Settings -> Engines).
import { el } from './format.js';
import { icon } from '../icons.js';

function formatKb(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(2)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatDshRuntime(raw) {
  if (!raw || typeof raw !== 'string') return { label: 'DSH 0.2.2+', title: '' };
  const parts = raw.split(/\s*\/\s*/).filter(Boolean);
  if (parts.length >= 4) {
    return { label: `DSH ${parts[0]} – ${parts[parts.length - 1]}`, title: `支持版本：${raw}` };
  }
  return { label: `DSH ${raw}`, title: '' };
}

export function mountDshBridgeView(host, { api, onChange = () => {} }) {
  const document = host.ownerDocument;
  host.classList?.add('dsh-bridge-updates');
  let status = null;
  let loading = false;
  let busy = false;
  let active = false;
  let generation = 0;
  let revision = 0;
  let feedback = { text: '', error: false };

  function render() {
    if (!status && !loading && !feedback.text) {
      host.hidden = true;
      host.replaceChildren();
      return;
    }
    host.hidden = false;
    const nodes = [];
    const head = el(document, 'div', 'settings-card-head');
    const titleWrap = el(document, 'div', 'dsh-bridge-title-wrap');
    const heading = el(document, 'h2', 'card-title');
    heading.id = 'dsh-bridge-title';
    heading.append(icon(document, 'plug'), document.createTextNode('DSH 桥接组件'));
    titleWrap.append(heading);
    if (status?.active?.version) {
      const badgeClass = status.active.source === 'standalone' ? 'engine-active' : 'engine-source';
      const badgeLabel = status.active.source === 'standalone'
        ? `v${status.active.version} · 独立更新`
        : `v${status.active.version} · 内置基线`;
      titleWrap.append(el(document, 'span', badgeClass, badgeLabel));
    }
    const checkBtn = el(document, 'button', 'btn', busy ? '处理中…' : '检查桥更新');
    checkBtn.id = 'dsh-bridge-check';
    checkBtn.type = 'button';
    checkBtn.disabled = loading || busy;
    checkBtn.addEventListener('click', () => {
      void runAction('check', {}, '正在检查独立 DSH 桥更新…');
    });
    head.append(titleWrap, checkBtn);
    nodes.push(head);

    nodes.push(el(document, 'p', 'fine', 'DSH MCP 桥可独立于码舱主程序更新，以便第一时间适配新版 DeepSeek Harness；异常时会自动或手动回退到内置基线。'));

    if (loading && !status) {
      const note = el(document, 'p', 'fine loading-label', '正在读取 DSH 桥接组件信息…');
      note.setAttribute('role', 'status');
      nodes.push(note);
      host.replaceChildren(...nodes);
      return;
    }

    if (status) {
      const facts = el(document, 'dl', 'card-facts');
      const addFact = (label, valueNode) => {
        const item = el(document, 'div');
        item.append(el(document, 'dt', '', label));
        const dd = el(document, 'dd');
        if (typeof valueNode === 'string') dd.textContent = valueNode;
        else dd.append(valueNode);
        item.append(dd);
        facts.append(item);
      };
      const sourceLabel = status.active?.source === 'standalone'
        ? `独立更新（基线 ${status.baseline?.version || '未知'}）`
        : '内置基线';
      addFact('当前版本', `${status.active?.version || '未知'} · ${sourceLabel}`);
      const runtime = formatDshRuntime(status.active?.dshRuntime);
      const runtimeEl = el(document, 'span', '', `${runtime.label} · 契约 v${status.active?.contractVersion ?? status.supportedContractVersion ?? 1}`);
      if (runtime.title) runtimeEl.title = runtime.title;
      addFact('适配范围', runtimeEl);
      if (status.repo) {
        const link = el(document, 'a', '', status.repo);
        link.href = status.releasesUrl || `https://github.com/${status.repo}/releases`;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        addFact('独立更新源', link);
      }
      nodes.push(facts);

      if (status.fallbackReason) {
        nodes.push(el(document, 'p', 'inline-error', `独立桥校验异常，已自动回退到内置基线：${status.fallbackReason}`));
      }
      if (status.latest?.available) {
        const latestRuntime = status.latest.dshRuntime ? formatDshRuntime(status.latest.dshRuntime) : null;
        const updateNote = el(
          document,
          'p',
          'fine',
          `可更新到 ${status.latest.version}${status.latest.downloadBytes ? `（${formatKb(status.latest.downloadBytes)}）` : ''}${latestRuntime ? ` · 适配 ${latestRuntime.label}` : ''}`
        );
        if (latestRuntime?.title) updateNote.title = latestRuntime.title;
        nodes.push(updateNote);
      } else if (status.latest && !status.latest.compatible) {
        nodes.push(el(document, 'p', 'inline-error', status.latest.incompatibilityReason || `最新桥 ${status.latest.version} 与当前码舱不兼容。`));
      }

      const bar = el(document, 'div', 'actions');
      if (status.latest?.available) {
        const installBtn = el(document, 'button', 'btn primary small', `安装 ${status.latest.version}`);
        installBtn.type = 'button';
        installBtn.disabled = busy;
        installBtn.addEventListener('click', () => {
          void runAction('install', { version: status.latest.version }, `正在下载并校验 ${status.latest.version}…`);
        });
        bar.append(installBtn);
      }

      const fileInput = el(document, 'input');
      fileInput.type = 'file';
      fileInput.accept = '.tar.gz,.tgz,application/gzip';
      fileInput.hidden = true;
      const importBtn = el(document, 'button', 'btn ghost small', '导入本地桥包');
      importBtn.type = 'button';
      importBtn.disabled = busy;
      importBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        fileInput.value = '';
        if (!file) return;
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          let binary = '';
          for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          }
          await runAction('installLocal', { archiveBase64: btoa(binary) }, `正在校验并安装 ${file.name}…`);
        } catch (err) {
          feedback = { text: err?.message || '读取本地桥包失败。', error: true };
          render();
        }
      });
      bar.append(importBtn);

      if (status.canRollback) {
        const rollbackBtn = el(document, 'button', 'btn ghost small', '回退到内置基线');
        rollbackBtn.type = 'button';
        rollbackBtn.disabled = busy;
        rollbackBtn.addEventListener('click', () => {
          void runAction('rollback', {}, '正在回退到内置基线桥…');
        });
        bar.append(rollbackBtn);
      }
      nodes.push(bar, fileInput);
    }

    if (feedback.text) {
      const msg = el(document, 'p', feedback.error ? 'inline-error' : 'fine', feedback.text);
      msg.setAttribute('role', 'status');
      nodes.push(msg);
    }
    host.replaceChildren(...nodes);
  }

  async function load(mine) {
    loading = true;
    render();
    try {
      const next = await api('/api/dsh/bridge/status', {});
      if (mine !== generation) return;
      revision++;
      status = next;
      feedback = { text: '', error: false };
    } catch (error) {
      if (mine !== generation) return;
      if (error?.code === 'LOCAL_ONLY' || error?.status === 403 || error?.status === 404) {
        status = null;
        feedback = { text: '', error: false };
      } else {
        feedback = { text: `无法读取 DSH 桥接组件状态：${error?.message || '请求失败'}`, error: true };
      }
    } finally {
      if (mine === generation) {
        loading = false;
        render();
      }
    }
  }

  async function runAction(action, payload = {}, busyLabel = '正在处理 DSH 桥…') {
    if (busy || loading) return;
    busy = true;
    feedback = { text: busyLabel, error: false };
    render();
    try {
      const next = await api('/api/dsh/bridge/' + action, payload);
      revision++;
      status = next;
      if (action === 'check') {
        feedback = next.latest?.available
          ? { text: `发现新版 DSH 桥 ${next.latest.version}${next.latest.downloadBytes ? `（${formatKb(next.latest.downloadBytes)}）` : ''}。`, error: false }
          : next.latest && !next.latest.compatible
            ? { text: next.latest.incompatibilityReason || '新版 DSH 桥要求更新码舱主程序。', error: true }
            : { text: `当前 DSH 桥 ${next.active?.version || ''} 已是最新。`, error: false };
      } else if (action === 'rollback') {
        feedback = {
          text: `已回退到内置基线桥（${next.active?.version || ''}）。${next.registrationSync?.synced ? '已同步更新 Codex MCP 注册。' : ''}`,
          error: false,
        };
        onChange();
      } else {
        feedback = {
          text: `已切换到独立 DSH 桥 ${next.active?.version || ''}。${next.registrationSync?.synced ? '已同步更新 Codex MCP 注册并排队刷新。' : '新会话将立即使用该版本。'}`,
          error: false,
        };
        onChange();
      }
    } catch (error) {
      feedback = { text: error?.message || 'DSH 桥操作失败。', error: true };
    } finally {
      busy = false;
      render();
    }
  }

  render();
  return {
    activate() {
      if (active && (status || loading)) return;
      active = true;
      return load(++generation);
    },
    refresh() {
      if (!active) return;
      return load(++generation);
    },
    deactivate() {
      active = false;
      generation++;
      loading = false;
    },
    update(next) {
      if (!next || busy) return;
      revision++;
      status = next;
      if (active) render();
    },
    get revision() {
      return revision;
    },
    get busy() {
      return busy;
    },
    snapshot: () => ({ status, loading, busy }),
  };
}
