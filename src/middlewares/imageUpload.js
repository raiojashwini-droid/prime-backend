const path = require('path');
const multer = require('multer');

const ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024 // 5 MB max for profile/vehicle photos
  },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    if (ALLOWED_IMAGE_EXTS.has(ext) || ALLOWED_IMAGE_MIMES.has(mime)) {
      return cb(null, true);
    }
    const err = new Error('Unsupported image format. Please upload JPG, PNG, or WEBP.');
    err.status = 400;
    return cb(err);
  }
});

/**
 * Reusable single-image upload middleware for driver avatars and vehicle photos.
 */
function imageUploadMiddleware(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    const status = err.code === 'LIMIT_FILE_SIZE' ? 400 : (err.status || 400);
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'Image exceeds the 5 MB upload limit.'
      : err.message || 'Image upload failed.';
    return res.status(status).json({
      success: false,
      error: { message, code: 'UPLOAD_ERROR' }
    });
  });
}

module.exports = imageUploadMiddleware;
