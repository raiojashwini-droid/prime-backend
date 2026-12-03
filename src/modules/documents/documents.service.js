const path = require('path');
const prisma = require('../../config/prisma');
const fileStorage = require('../../utils/fileStorage');

function safeFormatDate(d, fallback = null) {
  if (!d) return fallback;
  if (typeof d === 'string') return d.split('T')[0];
  if (d instanceof Date && !isNaN(d.getTime())) return d.toISOString().split('T')[0];
  try {
    const parsed = new Date(d);
    if (!isNaN(parsed.getTime())) return parsed.toISOString().split('T')[0];
  } catch (err) {}
  return fallback;
}

function formatBytes(bytes) {
  const num = Number(bytes || 0);
  if (!num || num <= 0) return '0 KB';
  if (num < 1024 * 1024) return `${Math.max(1, Math.round(num / 1024))} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

function inferExtensionType(doc, meta = {}) {
  if (meta.fileType) return String(meta.fileType).toUpperCase();
  const mime = String(doc.mime_type || '').toLowerCase();
  if (mime.includes('pdf')) return 'PDF';
  if (mime.includes('png')) return 'PNG';
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'JPG';
  if (mime.includes('webp')) return 'WEBP';
  if (mime.includes('wordprocessingml')) return 'DOCX';
  if (mime.includes('msword')) return 'DOC';
  const urlExt = doc.file_url ? path.extname(String(doc.file_url)).replace('.', '').toUpperCase() : '';
  return urlExt || 'FILE';
}

function formatDocument(doc) {
  let meta = {};
  if (doc.notes) {
    try {
      meta = JSON.parse(doc.notes);
    } catch (e) {
      meta = { rawNotes: doc.notes };
    }
  }

  const rawId = Number(doc.id);
  const formattedId = meta.customId || `DOC-${String(rawId + 500).padStart(3, '0')}`;

  let relatedTo = meta.relatedTo;
  if (!relatedTo) {
    if (doc.vehicles) {
      relatedTo = `Vehicle: ${doc.vehicles.make} ${doc.vehicles.model} (${doc.vehicles.plate})`;
    } else if (doc.drivers) {
      relatedTo = `Driver: ${doc.drivers.first_name} ${doc.drivers.last_name}`;
    } else if (doc.rentals) {
      relatedTo = `Contract: ${doc.rentals.contract_no}`;
    } else {
      relatedTo = 'General Fleet Operations Hub';
    }
  }

  const expiryStr = safeFormatDate(doc.expiry_date, null);
  const uploadedDateStr = safeFormatDate(doc.created_at, new Date().toISOString().split('T')[0]);

  const uploaderName = doc.users
    ? `${doc.users.name || doc.users.email} (${doc.users.role || 'Staff'})`
    : (meta.uploadedBy || 'Staff Member');

  let status = 'Valid';
  if (expiryStr) {
    const diffDays = Math.ceil((new Date(expiryStr) - new Date()) / (1000 * 60 * 60 * 24));
    if (diffDays < 0) status = 'Expired';
    else if (diffDays <= 30) status = 'Expiring Soon';
  }

  const fileUrlStr = String(doc.file_url || '');
  const isRemoteFile = fileUrlStr.startsWith('http://') || fileUrlStr.startsWith('https://');
  const hasLocalFile = !isRemoteFile && Boolean(fileStorage.getLocalFilePath(fileUrlStr));
  const hasRealFile = (isRemoteFile && !fileUrlStr.includes('storage.primeroute.io')) || hasLocalFile;
  const computedSize = doc.file_size ? formatBytes(doc.file_size) : (meta.fileSize || '—');

  return {
    id: formattedId,
    dbId: rawId,
    name: doc.title,
    type: (doc.document_type || 'other').toLowerCase(),
    category: meta.category || doc.document_type || 'General Document',
    linkedRecord: meta.linkedRecord || {
      type: doc.vehicle_id ? 'vehicle' : doc.driver_id ? 'driver' : doc.rental_id ? 'rental' : 'general',
      id: doc.vehicle_id ? `VEH-${String(doc.vehicle_id).padStart(3, '0')}` : 'GEN-FLEET',
      formatted: relatedTo
    },
    relatedTo,
    expiryDate: expiryStr,
    uploadedBy: uploaderName,
    uploadedDate: uploadedDateStr,
    version: meta.version || (doc.document_versions?.[0] ? `v${doc.document_versions[0].version_number}.0` : 'v1.0'),
    fileSize: computedSize,
    fileType: inferExtensionType(doc, meta),
    mimeType: doc.mime_type || 'application/octet-stream',
    originalFileName: meta.originalFileName || null,
    fileUrl: doc.file_url,
    storageProvider: meta.storageProvider || (isRemoteFile ? 'cloudinary' : 'local'),
    hasRealFile,
    status,
    isRestricted: Boolean(meta.isRestricted),
    versionHistory: doc.document_versions?.length
      ? doc.document_versions.map((v) => ({
          version: `v${v.version_number}.0`,
          uploadedDate: safeFormatDate(v.created_at, uploadedDateStr),
          uploadedBy: uploaderName,
          notes: v.change_summary || 'Document upload',
          fileSize: v.file_size ? formatBytes(v.file_size) : computedSize
        }))
      : [
          {
            version: meta.version || 'v1.0',
            uploadedDate: uploadedDateStr,
            uploadedBy: uploaderName,
            notes: meta.notes || 'Initial document upload',
            fileSize: computedSize
          }
        ]
  };
}

async function findRawDocument(id) {
  const includeRel = {
    vehicles: true,
    drivers: true,
    rentals: true,
    users: true,
    document_versions: { orderBy: { version_number: 'desc' } }
  };

  const numId = Number(id);
  if (!isNaN(numId) && numId > 0) {
    const byNum = await prisma.documents.findUnique({
      where: { id: BigInt(numId) },
      include: includeRel
    });
    if (byNum) return byNum;
  }

  const all = await prisma.documents.findMany({ include: includeRel });
  return (
    all.find((d) => {
      if (d.notes && d.notes.includes(String(id))) return true;
      const formatted = `DOC-${String(Number(d.id) + 500).padStart(3, '0')}`;
      return formatted === String(id);
    }) || null
  );
}

async function getAllDocuments() {
  const list = await prisma.documents.findMany({
    include: {
      vehicles: true,
      drivers: true,
      rentals: true,
      users: true,
      document_versions: { orderBy: { version_number: 'desc' } }
    },
    orderBy: { id: 'desc' }
  });

  return list.map(formatDocument);
}

async function getDocumentById(id) {
  const doc = await findRawDocument(id);
  if (!doc) return null;
  return formatDocument(doc);
}

async function createDocument(data, file, userId) {
  const uploaded = await fileStorage.uploadFileBuffer(file, 'documents');
  const extFromName = path.extname(file.originalname || '').replace('.', '').toUpperCase() || 'PDF';

  const meta = {
    category: data.category,
    linkedRecord: data.linkedRecord,
    relatedTo: data.relatedTo,
    isRestricted: Boolean(data.isRestricted),
    version: data.version || 'v1.0',
    fileSize: formatBytes(uploaded.fileSize),
    fileType: extFromName,
    originalFileName: file.originalname,
    storageProvider: uploaded.storageProvider,
    cloudinaryPublicId: uploaded.publicId,
    cloudinaryResourceType: uploaded.resourceType,
    uploadedBy: data.uploadedBy,
    notes: data.notes
  };

  let vehicleId = null;
  let driverId = null;
  let rentalId = null;

  if (data.linkedRecord?.type === 'vehicle' && data.linkedRecord.id) {
    const raw = parseInt(String(data.linkedRecord.id).replace(/[^0-9]/g, ''), 10);
    if (!isNaN(raw) && raw > 0) vehicleId = BigInt(raw);
  } else if (data.linkedRecord?.type === 'driver' && data.linkedRecord.id) {
    const raw = parseInt(String(data.linkedRecord.id).replace(/[^0-9]/g, ''), 10);
    if (!isNaN(raw) && raw > 0) driverId = BigInt(raw);
  } else if (data.linkedRecord?.type === 'rental' && data.linkedRecord.id) {
    const raw = parseInt(String(data.linkedRecord.id).replace(/[^0-9]/g, ''), 10);
    if (!isNaN(raw) && raw > 0) rentalId = BigInt(raw);
  }

  let expiryDate = null;
  if (data.expiryDate && data.expiryDate !== 'Permanent') {
    try {
      const parsed = new Date(data.expiryDate);
      if (!isNaN(parsed.getTime())) expiryDate = parsed;
    } catch (e) {}
  }

  const versionMatch = String(data.version || '1').match(/\d+/);
  const versionNum = versionMatch ? Number(versionMatch[0]) : 1;

  const created = await prisma.documents.create({
    data: {
      title: data.name || path.basename(file.originalname, path.extname(file.originalname)) || 'Untitled Document',
      document_type: (data.type || 'other').toLowerCase(),
      file_url: uploaded.fileUrl,
      file_size: uploaded.fileSize,
      mime_type: uploaded.mimeType,
      vehicle_id: vehicleId,
      driver_id: driverId,
      rental_id: rentalId,
      uploaded_by: userId ? BigInt(userId) : null,
      expiry_date: expiryDate,
      notes: JSON.stringify(meta),
      document_versions: {
        create: {
          version_number: versionNum,
          file_url: uploaded.fileUrl,
          file_size: uploaded.fileSize,
          uploaded_by: userId ? BigInt(userId) : null,
          change_summary: data.notes || 'Uploaded document file'
        }
      }
    },
    include: {
      vehicles: true,
      drivers: true,
      rentals: true,
      users: true,
      document_versions: { orderBy: { version_number: 'desc' } }
    }
  });

  return formatDocument(created);
}

async function deleteDocument(id) {
  const doc = await findRawDocument(id);

  if (doc) {
    let meta = {};
    try {
      meta = doc.notes ? JSON.parse(doc.notes) : {};
    } catch {}

    await prisma.documents.delete({ where: { id: doc.id } });
    await fileStorage.deleteStoredFile({
      fileUrl: doc.file_url,
      publicId: meta.cloudinaryPublicId,
      resourceType: meta.cloudinaryResourceType
    });
    return { success: true, message: 'Document permanently deleted from database and storage' };
  }

  return { success: true, message: 'Document already removed' };
}

module.exports = {
  formatDocument,
  findRawDocument,
  getAllDocuments,
  getDocumentById,
  createDocument,
  deleteDocument
};
