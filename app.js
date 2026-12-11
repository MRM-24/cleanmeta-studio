import { cleanImageBytes, inspectImageBytes } from './lib/metadata-engine.js';
import { createZipBlob } from './lib/mini-zip.js';

const state = {
  mode: 'smart',
  keepGps: false,
  stripComments: true,
  reencode: false,
  items: [] // Array<{ id, file, originalBytes, thumbUrl, cleanedBytes, cleanedMime, report, verifyReport, error, expanded }>
};

// DOM Elements
const modeRadios = document.querySelectorAll('input[name="cleanMode"]');
const modeSmartCard = document.getElementById('modeSmartCard');
const modeFullCard = document.getElementById('modeFullCard');
const keepGpsWrap = document.getElementById('keepGpsWrap');
const keepGpsToggle = document.getElementById('keepGpsToggle');
const stripCommentsWrap = document.getElementById('stripCommentsWrap');
const stripCommentsToggle = document.getElementById('stripCommentsToggle');
const reencodeWrap = document.getElementById('reencodeWrap');
const reencodeToggle = document.getElementById('reencodeToggle');

const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('fileInput');
const browseBtn = document.getElementById('browseBtn');
const batchBar = document.getElementById('batchBar');
const batchStats = document.getElementById('batchStats');
const clearAllBtn = document.getElementById('clearAllBtn');
const downloadAllBtn = document.getElementById('downloadAllBtn');
const resultsList = document.getElementById('resultsList');

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getCleanFilename(originalName, mimeType) {
  const dot = originalName.lastIndexOf('.');
  const base = dot > 0 ? originalName.slice(0, dot) : originalName;
  const extMap = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp'
  };
  const ext = extMap[mimeType] || (dot > 0 ? originalName.slice(dot + 1) : 'jpg');
  return `${base}_clean.${ext}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function reencodeViaCanvas(uint8Array, mimeType) {
  const blob = new Blob([uint8Array], { type: mimeType });
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  const outMime = mimeType === 'image/png' ? 'image/png' : mimeType === 'image/webp' ? 'image/webp' : 'image/jpeg';
  const quality = outMime === 'image/png' ? undefined : 0.95;

  const outBlob = await new Promise((resolve) => canvas.toBlob(resolve, outMime, quality));
  const buffer = await outBlob.arrayBuffer();
  return { bytes: new Uint8Array(buffer), mimeType: outMime };
}

async function processItem(item) {
  try {
    const result = cleanImageBytes(item.originalBytes, {
      mode: state.mode,
      keepGps: state.keepGps,
      stripComments: state.stripComments
    });

    let finalBytes = result.bytes;
    let finalMime = result.mimeType;

    if (state.mode === 'full' && state.reencode) {
      const reencoded = await reencodeViaCanvas(result.bytes, result.mimeType);
      finalBytes = reencoded.bytes;
      finalMime = reencoded.mimeType;
      result.report.cleanedBytes = finalBytes.length;
    }

    // Re-inspect cleaned output to verify zero AI markers remain
    const verifyReport = inspectImageBytes(finalBytes);

    item.cleanedBytes = finalBytes;
    item.cleanedMime = finalMime;
    item.report = result.report;
    item.verifyReport = verifyReport;
    item.error = null;
  } catch (err) {
    item.error = err.message || 'Failed to process image.';
    item.cleanedBytes = null;
  }
}

async function reprocessAll() {
  for (const item of state.items) {
    await processItem(item);
  }
  render();
}

async function addFiles(fileList) {
  const files = Array.from(fileList).filter((f) => f && f.size > 0);
  if (files.length === 0) return;

  for (const file of files) {
    const buffer = await file.arrayBuffer();
    const originalBytes = new Uint8Array(buffer);
    const thumbUrl = URL.createObjectURL(file);

    const item = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      originalBytes,
      thumbUrl,
      cleanedBytes: null,
      cleanedMime: file.type || 'image/jpeg',
      report: null,
      verifyReport: null,
      error: null,
      expanded: false
    };

    await processItem(item);
    state.items.unshift(item);
  }

  render();
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function syncOptionVisibility() {
  const isSmart = state.mode === 'smart';
  modeSmartCard.classList.toggle('active', isSmart);
  modeFullCard.classList.toggle('active', !isSmart);
  keepGpsWrap.classList.toggle('hidden', !isSmart);
  stripCommentsWrap.classList.toggle('hidden', !isSmart);
  reencodeWrap.classList.toggle('hidden', isSmart);
}

function render() {
  const validItems = state.items.filter((i) => !i.error && i.cleanedBytes);

  if (state.items.length > 0) {
    batchBar.classList.remove('hidden');
    const totalRemoved = validItems.reduce((sum, i) => sum + (i.report?.aiRisks?.length || 0), 0);
    batchStats.textContent = `${validItems.length} of ${state.items.length} image${state.items.length === 1 ? '' : 's'} cleaned · ${totalRemoved} AI/edit marker${totalRemoved === 1 ? '' : 's'} stripped`;
    downloadAllBtn.textContent = validItems.length > 1 ? `Download All (${validItems.length} in .zip)` : 'Download Clean Image';
    downloadAllBtn.disabled = validItems.length === 0;
  } else {
    batchBar.classList.add('hidden');
  }

  resultsList.innerHTML = '';

  for (const item of state.items) {
    const card = document.createElement('article');
    card.className = 'result-card';

    if (item.error) {
      card.innerHTML = `
        <div class="error-banner">
          <strong>${escapeHtml(item.file.name)}</strong> — ${escapeHtml(item.error)}
        </div>
      `;
      resultsList.appendChild(card);
      continue;
    }

    const r = item.report;
    const v = item.verifyReport;
    const removedCount = r.aiRisks.length;
    const keptCameraCount = v.cameraInfo.length;
    const remainingAiCount = v.aiRisks.length;
    const savedBytes = Math.max(0, r.originalBytes - r.cleanedBytes);
    const qualityNote = state.mode === 'full' && state.reencode ? 'Re-encoded' : 'Lossless pixels';

    const pills = [];
    if (removedCount > 0) {
      pills.push(`<span class="pill pill-removed">${removedCount} AI/Edit Marker${removedCount === 1 ? '' : 's'} Removed</span>`);
    } else {
      pills.push(`<span class="pill pill-clean">No AI Markers Detected</span>`);
    }

    if (state.mode === 'smart') {
      if (keptCameraCount > 0) {
        pills.push(`<span class="pill pill-kept">${keptCameraCount} Camera EXIF Tag${keptCameraCount === 1 ? '' : 's'} Kept</span>`);
      } else {
        pills.push(`<span class="pill pill-clean">No Camera EXIF Present</span>`);
      }
      if (r.hasGps) {
        pills.push(state.keepGps
          ? `<span class="pill pill-warn">GPS Preserved</span>`
          : `<span class="pill pill-removed">GPS Stripped</span>`);
      }
    } else {
      pills.push(`<span class="pill pill-removed">All Metadata Stripped</span>`);
    }

    if (remainingAiCount === 0) {
      pills.push(`<span class="pill pill-kept">Verified 0 AI Tags</span>`);
    }

    card.innerHTML = `
      <div class="result-main">
        <img class="thumb" src="${item.thumbUrl}" alt="${escapeHtml(item.file.name)}" />
        <div class="result-meta">
          <div class="result-title-row">
            <span class="result-name">${escapeHtml(item.file.name)}</span>
            <span class="fmt-tag">${escapeHtml(r.format)}</span>
          </div>
          <div class="result-sub">
            ${formatBytes(r.originalBytes)} → ${formatBytes(r.cleanedBytes)}
            ${savedBytes > 0 ? `(-${formatBytes(savedBytes)} metadata)` : ''}
            · ${qualityNote}
          </div>
          <div class="status-pills">${pills.join('')}</div>
        </div>
        <div class="result-actions">
          <button type="button" class="btn btn-secondary btn-sm inspect-btn" data-id="${item.id}">
            ${item.expanded ? 'Hide Details' : 'Inspect'}
          </button>
          <button type="button" class="btn btn-primary btn-sm download-btn" data-id="${item.id}">
            Download
          </button>
        </div>
      </div>
    `;

    if (item.expanded) {
      const removedHtml = r.aiRisks.length > 0
        ? r.aiRisks.map((risk) => `
            <li class="inspector-item risk">
              <strong>${escapeHtml(risk.source)}</strong>
              <span>${escapeHtml(risk.detail)}</span>
            </li>
          `).join('')
        : `<li class="inspector-empty">No AI, C2PA, XMP, or editing software markers were found in this image.</li>`;

      const keptHtml = v.cameraInfo.length > 0
        ? v.cameraInfo.map((info) => `
            <li class="inspector-item kept">
              <strong>${escapeHtml(info.label)}</strong>
              <span>${escapeHtml(info.value)}</span>
            </li>
          `).join('')
        : `<li class="inspector-empty">${state.mode === 'full' ? 'All EXIF metadata was stripped in Full Scrub mode.' : 'Original image did not contain camera EXIF tags.'}</li>`;

      const drawer = document.createElement('div');
      drawer.className = 'inspector';
      drawer.innerHTML = `
        <div class="inspector-col">
          <h4>Removed (${r.aiRisks.length})</h4>
          <ul class="inspector-list">${removedHtml}</ul>
        </div>
        <div class="inspector-col">
          <h4>Preserved in Output (${v.cameraInfo.length})</h4>
          <ul class="inspector-list">
            ${keptHtml}
            ${r.hasIccProfile ? `<li class="inspector-item kept"><strong>ICC Color Profile</strong><span>Preserved for accurate colors</span></li>` : ''}
          </ul>
        </div>
      `;
      card.appendChild(drawer);
    }

    resultsList.appendChild(card);
  }
}

// Event Listeners
modeRadios.forEach((radio) => {
  radio.addEventListener('change', (e) => {
    state.mode = e.target.value;
    syncOptionVisibility();
    reprocessAll();
  });
});

keepGpsToggle.addEventListener('change', (e) => {
  state.keepGps = e.target.checked;
  reprocessAll();
});

stripCommentsToggle.addEventListener('change', (e) => {
  state.stripComments = e.target.checked;
  reprocessAll();
});

reencodeToggle.addEventListener('change', (e) => {
  state.reencode = e.target.checked;
  reprocessAll();
});

browseBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  fileInput.click();
});

dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});

fileInput.addEventListener('change', (e) => {
  addFiles(e.target.files);
  fileInput.value = '';
});

dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});

dropzone.addEventListener('dragleave', () => {
  dropzone.classList.remove('dragover');
});

dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  if (e.dataTransfer?.files?.length) {
    addFiles(e.dataTransfer.files);
  }
});

// Support Paste from Clipboard (Ctrl+V / Cmd+V)
window.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  const files = [];
  for (const item of items) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (files.length > 0) {
    addFiles(files);
  }
});

resultsList.addEventListener('click', (e) => {
  const inspectBtn = e.target.closest('.inspect-btn');
  if (inspectBtn) {
    const item = state.items.find((i) => i.id === inspectBtn.dataset.id);
    if (item) {
      item.expanded = !item.expanded;
      render();
    }
    return;
  }

  const downloadBtn = e.target.closest('.download-btn');
  if (downloadBtn) {
    const item = state.items.find((i) => i.id === downloadBtn.dataset.id);
    if (item && item.cleanedBytes) {
      const blob = new Blob([item.cleanedBytes], { type: item.cleanedMime });
      triggerDownload(blob, getCleanFilename(item.file.name, item.cleanedMime));
    }
  }
});

clearAllBtn.addEventListener('click', () => {
  for (const item of state.items) {
    if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl);
  }
  state.items = [];
  render();
});

downloadAllBtn.addEventListener('click', () => {
  const valid = state.items.filter((i) => !i.error && i.cleanedBytes);
  if (valid.length === 0) return;

  if (valid.length === 1) {
    const item = valid[0];
    const blob = new Blob([item.cleanedBytes], { type: item.cleanedMime });
    triggerDownload(blob, getCleanFilename(item.file.name, item.cleanedMime));
    return;
  }

  const usedNames = new Set();
  const zipEntries = valid.map((item) => {
    let name = getCleanFilename(item.file.name, item.cleanedMime);
    let counter = 2;
    while (usedNames.has(name)) {
      const dot = name.lastIndexOf('.');
      name = `${name.slice(0, dot)}_${counter}${name.slice(dot)}`;
      counter++;
    }
    usedNames.add(name);
    return { name, bytes: item.cleanedBytes };
  });

  const zipBlob = createZipBlob(zipEntries);
  triggerDownload(zipBlob, 'cleanmeta-images.zip');
});

syncOptionVisibility();
