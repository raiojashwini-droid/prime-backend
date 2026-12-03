const vehiclesService = require('./vehicles.service');
const fileStorage = require('../../utils/fileStorage');

async function uploadVehicleImage(req, res, next) {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: { message: 'Please select an image file to upload.', code: 'FILE_REQUIRED' }
      });
    }
    const stored = await fileStorage.uploadFileBuffer(req.file, 'vehicles');
    return res.status(200).json({
      success: true,
      data: {
        fileUrl: stored.fileUrl,
        storageProvider: stored.storageProvider,
        publicId: stored.publicId
      }
    });
  } catch (error) {
    next(error);
  }
}

async function listVehicles(req, res, next) {
  try {
    const list = await vehiclesService.getAllVehicles();
    return res.status(200).json({ success: true, data: list });
  } catch (error) {
    next(error);
  }
}

async function getVehicle(req, res, next) {
  try {
    const vehicle = await vehiclesService.getVehicleById(req.params.id);
    return res.status(200).json({ success: true, data: vehicle });
  } catch (error) {
    next(error);
  }
}

async function getVehicleDetails(req, res, next) {
  try {
    const details = await vehiclesService.getVehicleDetails(req.params.id);
    return res.status(200).json({ success: true, data: details });
  } catch (error) {
    next(error);
  }
}

async function createVehicle(req, res, next) {
  try {
    const created = await vehiclesService.createVehicle(req.body);
    return res.status(201).json({ success: true, data: created });
  } catch (error) {
    next(error);
  }
}

async function updateVehicle(req, res, next) {
  try {
    const updated = await vehiclesService.updateVehicle(req.params.id, req.body);
    return res.status(200).json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
}

async function deleteVehicle(req, res, next) {
  try {
    const result = await vehiclesService.deleteVehicle(req.params.id);
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  listVehicles,
  getVehicle,
  getVehicleDetails,
  createVehicle,
  updateVehicle,
  deleteVehicle,
  uploadVehicleImage
};
