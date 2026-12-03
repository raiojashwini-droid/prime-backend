const express = require('express');
const path = require('path');
const multer = require('multer');
const router = express.Router();
const documentsController = require('./documents.controller');
const { authenticate } = require('../../middlewares/auth');

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.doc', '.docx']);
const ALLOWED_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024 // 15 MB
  },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    if (ALLOWED_EXTENSIONS.has(ext) || ALLOWED_MIMES.has(mime)) {
      return cb(null, true);
    }
    const err = new Error('Unsupported file type. Allowed formats: PDF, JPG, PNG, WEBP, DOC, DOCX.');
    err.status = 400;
    return cb(err);
  }
});

function handleUploadMiddleware(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    const status = err.code === 'LIMIT_FILE_SIZE' ? 400 : (err.status || 400);
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'File size exceeds the 15 MB upload limit.'
      : (err.message || 'Invalid file upload request.');
    return res.status(status).json({
      success: false,
      error: { message }
    });
  });
}

router.use(authenticate);

router.get('/', documentsController.listDocuments);
router.get('/storage-status', documentsController.getStorageStatus);
router.get('/:id/file', documentsController.streamDocumentFile);
router.get('/:id', documentsController.getDocument);
router.post('/', handleUploadMiddleware, documentsController.createDocument);
router.delete('/:id', documentsController.deleteDocument);

module.exports = router;
