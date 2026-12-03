const express = require('express');
const router = express.Router();
const reportsController = require('./reports.controller');
const { authenticate } = require('../../middlewares/auth');

router.use(authenticate);

router.get('/', reportsController.getReports);

module.exports = router;
