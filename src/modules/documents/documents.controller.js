const documentsService = require('./documents.service');
const fileStorage = require('../../utils/fileStorage');

const RESTRICTED_ROLES = new Set(['owner', 'secondary_admin', 'finance']);

async function getStorageStatus(req, res, next) {
  try {
    const cloudinaryConfigured = fileStorage.isCloudinaryConfigured();
    return res.status(200).json({
      success: true,
      data: {
        provider: cloudinaryConfigured ? 'cloudinary' : 'local',
        cloudinaryConfigured
      }
    });
  } catch (error) {
    next(error);
  }
}

async function listDocuments(req, res, next) {
  try {
    const list = await documentsService.getAllDocuments();
    return res.status(200).json({ success: true, data: list });
  } catch (error) {
    next(error);
  }
}

async function getDocument(req, res, next) {
  try {
    const doc = await documentsService.getDocumentById(req.params.id);
    if (!doc) {
      return res.status(404).json({ success: false, error: { message: 'Document not found' } });
    }
    return res.status(200).json({ success: true, data: doc });
  } catch (error) {
    next(error);
  }
}

async function streamDocumentFile(req, res, next) {
  try {
    const rawDoc = await documentsService.findRawDocument(req.params.id);
    if (!rawDoc) {
      return res.status(404).json({ success: false, error: { message: 'Document not found' } });
    }

    const formatted = documentsService.formatDocument(rawDoc);
    if (formatted.isRestricted) {
      const role = String(req.user?.role || '').toLowerCase();
      if (!RESTRICTED_ROLES.has(role)) {
        return res.status(403).json({
          success: false,
          error: { message: 'Access denied: Restricted document requires Owner, Secondary Admin, or Finance role.' }
        });
      }
    }

    let meta = {};
    try {
      meta = rawDoc.notes ? JSON.parse(rawDoc.notes) : {};
    } catch {}

    const download = req.query.download === '1' || req.query.download === 'true';
    await fileStorage.streamStoredFile(res, {
      fileUrl: rawDoc.file_url,
      publicId: meta.cloudinaryPublicId || null,
      resourceType: meta.cloudinaryResourceType || null,
      mimeType: rawDoc.mime_type,
      fileName: formatted.originalFileName || `${formatted.name}.${String(formatted.fileType || 'pdf').toLowerCase()}`,
      download
    });
  } catch (error) {
    if (!res.headersSent) {
      return res.status(error.status || 500).json({
        success: false,
        error: { message: error.message || 'Failed to read document file' }
      });
    }
    next(error);
  }
}

async function createDocument(req, res, next) {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: { message: 'Please attach a real file (PDF, JPG, PNG, WEBP, DOC, or DOCX) to upload.' }
      });
    }

    const userId = req.user?.id || null;
    const payload = { ...req.body };
    if (typeof payload.linkedRecord === 'string') {
      try {
        payload.linkedRecord = JSON.parse(payload.linkedRecord);
      } catch {
        payload.linkedRecord = null;
      }
    }
    if (typeof payload.isRestricted === 'string') {
      payload.isRestricted = payload.isRestricted === 'true';
    }

    const created = await documentsService.createDocument(payload, req.file, userId);
    return res.status(201).json({ success: true, data: created });
  } catch (error) {
    next(error);
  }
}

async function deleteDocument(req, res, next) {
  try {
    const result = await documentsService.deleteDocument(req.params.id);
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  getStorageStatus,
  listDocuments,
  getDocument,
  streamDocumentFile,
  createDocument,
  deleteDocument
};
