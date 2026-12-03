const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { v2: cloudinary } = require('cloudinary');
const env = require('../config/env');

const UPLOAD_ROOT = path.resolve(__dirname, '../../', env.UPLOAD_DIR || 'uploads');
const DOCS_UPLOAD_DIR = path.join(UPLOAD_ROOT, 'documents');

function ensureLocalDir(dir = DOCS_UPLOAD_DIR) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function isCloudinaryConfigured() {
  return Boolean(
    env.CLOUDINARY_CLOUD_NAME &&
      env.CLOUDINARY_API_KEY &&
      env.CLOUDINARY_API_SECRET
  );
}

function initCloudinary() {
  if (!isCloudinaryConfigured()) return false;
  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
    secure: true
  });
  return true;
}

function sanitizeFilename(originalName = 'document') {
  const ext = path.extname(originalName).toLowerCase();
  const base = path.basename(originalName, ext).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'document';
  return { base, ext };
}

function resolveCloudinaryResourceType(mimeType = '', ext = '') {
  const lowerMime = String(mimeType).toLowerCase();
  const lowerExt = String(ext).toLowerCase();
  if (lowerMime.startsWith('image/') || ['.jpg', '.jpeg', '.png', '.webp'].includes(lowerExt)) {
    return 'image';
  }
  // Use 'raw' for PDF and Office documents so delivery works immediately on new Cloudinary accounts without PDF-image security blocks
  return 'raw';
}

async function uploadFileBuffer(file, subfolder = 'documents') {
  if (!file || !file.buffer) {
    throw new Error('No file buffer provided for upload.');
  }

  const { base, ext } = sanitizeFilename(file.originalname);
  const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;

  if (initCloudinary()) {
    const configuredRoot = (env.CLOUDINARY_FOLDER || 'primeroute/documents').replace(/\/documents\/?$/i, '');
    const folder = subfolder === 'documents' && env.CLOUDINARY_FOLDER
      ? env.CLOUDINARY_FOLDER
      : `${configuredRoot}/${subfolder}`;
    const resourceType = resolveCloudinaryResourceType(file.mimetype, ext);
    const publicId = resourceType === 'raw' ? `${base}-${uniqueSuffix}${ext}` : `${base}-${uniqueSuffix}`;

    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder,
          public_id: publicId,
          resource_type: resourceType,
          use_filename: true,
          unique_filename: false
        },
        (error, res) => {
          if (error) return reject(error);
          return resolve(res);
        }
      );
      stream.end(file.buffer);
    });

    return {
      fileUrl: result.secure_url,
      publicId: result.public_id,
      resourceType: result.resource_type || resourceType,
      storageProvider: 'cloudinary',
      fileSize: Number(result.bytes || file.size || file.buffer.length),
      mimeType: file.mimetype || 'application/octet-stream',
      originalName: file.originalname
    };
  }

  // Fallback to local disk storage when Cloudinary credentials are not set
  const targetDir = path.join(UPLOAD_ROOT, subfolder);
  ensureLocalDir(targetDir);
  const storedFileName = `${base}-${uniqueSuffix}${ext}`;
  const fullPath = path.join(targetDir, storedFileName);
  await fs.promises.writeFile(fullPath, file.buffer);

  return {
    fileUrl: `/uploads/${subfolder}/${storedFileName}`,
    publicId: null,
    resourceType: null,
    storageProvider: 'local',
    fileSize: Number(file.size || file.buffer.length),
    mimeType: file.mimetype || 'application/octet-stream',
    originalName: file.originalname
  };
}

async function deleteStoredFile({ fileUrl, publicId, resourceType } = {}) {
  if (publicId && initCloudinary()) {
    try {
      await cloudinary.uploader.destroy(publicId, {
        resource_type: resourceType || 'image',
        invalidate: true
      });
    } catch (err) {
      console.warn('Cloudinary file deletion warning:', err.message);
    }
    return;
  }

  if (fileUrl && String(fileUrl).startsWith('/uploads/')) {
    const rel = String(fileUrl).replace(/^\/+/, '');
    const absPath = path.resolve(__dirname, '../../', rel);
    if (absPath.startsWith(UPLOAD_ROOT) && fs.existsSync(absPath)) {
      await fs.promises.unlink(absPath).catch(() => {});
    }
  }
}

function getLocalFilePath(fileUrl) {
  if (!fileUrl || !String(fileUrl).startsWith('/uploads/')) return null;
  const rel = String(fileUrl).replace(/^\/+/, '');
  const absPath = path.resolve(__dirname, '../../', rel);
  if (!absPath.startsWith(UPLOAD_ROOT)) return null;
  return fs.existsSync(absPath) ? absPath : null;
}

function pipeRemoteUrl(urlStr, res, { contentType, disposition, filename }) {
  return new Promise((resolve, reject) => {
    const client = urlStr.startsWith('https:') ? https : http;
    client
      .get(urlStr, (upstream) => {
        if (upstream.statusCode >= 300 && upstream.statusCode < 400 && upstream.headers.location) {
          upstream.resume();
          return pipeRemoteUrl(upstream.headers.location, res, { contentType, disposition, filename })
            .then(resolve)
            .catch(reject);
        }

        if (upstream.statusCode >= 400) {
          upstream.resume();
          const err = new Error(`Storage provider returned HTTP ${upstream.statusCode}`);
          err.status = upstream.statusCode === 404 ? 404 : 502;
          return reject(err);
        }

        res.setHeader('Content-Type', contentType || upstream.headers['content-type'] || 'application/octet-stream');
        if (disposition && filename) {
          res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"`);
        }
        upstream.pipe(res);
        upstream.on('end', resolve);
        upstream.on('error', reject);
      })
      .on('error', reject);
  });
}

async function streamStoredFile(res, { fileUrl, publicId, resourceType, mimeType, fileName, download = false }) {
  const safeName = (fileName || 'document').replace(/["\r\n]/g, '_');
  const disposition = download ? 'attachment' : 'inline';

  if (!fileUrl) {
    const err = new Error('No file URL associated with this document.');
    err.status = 404;
    throw err;
  }

  if (String(fileUrl).startsWith('http://') || String(fileUrl).startsWith('https://')) {
    let targetUrl = fileUrl;

    // For Cloudinary raw/PDF assets, use signed private_download_url when credentials exist so PDF/DOCX delivery never hits default ACL 401
    if (publicId && (resourceType === 'raw' || String(mimeType || '').includes('pdf')) && initCloudinary()) {
      targetUrl = cloudinary.utils.private_download_url(publicId, '', {
        resource_type: resourceType || 'raw',
        type: 'upload',
        expires_at: Math.floor(Date.now() / 1000) + 300
      });
    }

    try {
      await pipeRemoteUrl(targetUrl, res, {
        contentType: mimeType,
        disposition,
        filename: safeName
      });
      return;
    } catch (err) {
      // Fallback: if plain URL got 401 and publicId is known, retry via signed private_download_url
      if (err.status === 401 || err.status === 502) {
        if (publicId && initCloudinary()) {
          const fallbackSignedUrl = cloudinary.utils.private_download_url(publicId, '', {
            resource_type: resourceType || 'raw',
            type: 'upload',
            expires_at: Math.floor(Date.now() / 1000) + 300
          });
          await pipeRemoteUrl(fallbackSignedUrl, res, {
            contentType: mimeType,
            disposition,
            filename: safeName
          });
          return;
        }
      }
      throw err;
    }
  }

  const localPath = getLocalFilePath(fileUrl);
  if (!localPath) {
    const err = new Error('Uploaded file not found on storage (legacy metadata-only record). Please re-upload the document.');
    err.status = 404;
    throw err;
  }

  res.setHeader('Content-Type', mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `${disposition}; filename="${safeName}"`);
  return res.sendFile(localPath);
}

module.exports = {
  isCloudinaryConfigured,
  uploadFileBuffer,
  deleteStoredFile,
  streamStoredFile,
  getLocalFilePath
};
