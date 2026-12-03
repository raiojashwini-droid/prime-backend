const express = require('express');
const router = express.Router();
const vehiclesController = require('./vehicles.controller');
const { authenticate } = require('../../middlewares/auth');
const imageUpload = require('../../middlewares/imageUpload');

router.use(authenticate);

router.post('/image', imageUpload, vehiclesController.uploadVehicleImage);
router.get('/', vehiclesController.listVehicles);
router.get('/:id/details', vehiclesController.getVehicleDetails);
router.get('/:id', vehiclesController.getVehicle);
router.post('/', vehiclesController.createVehicle);
router.put('/:id', vehiclesController.updateVehicle);
router.delete('/:id', vehiclesController.deleteVehicle);

module.exports = router;
