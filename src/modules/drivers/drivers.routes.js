const express = require('express');
const router = express.Router();
const driversController = require('./drivers.controller');
const { authenticate } = require('../../middlewares/auth');
const imageUpload = require('../../middlewares/imageUpload');

router.use(authenticate);

router.post('/avatar', imageUpload, driversController.uploadAvatar);
router.get('/', driversController.listDrivers);
router.get('/:id/details', driversController.getDriverDetails);
router.get('/:id', driversController.getDriver);
router.post('/', driversController.createDriver);
router.put('/:id', driversController.updateDriver);
router.delete('/:id', driversController.deleteDriver);

module.exports = router;
