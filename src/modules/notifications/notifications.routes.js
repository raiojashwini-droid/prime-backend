const express = require('express');
const router = express.Router();
const notificationsController = require('./notifications.controller');
const { authenticate } = require('../../middlewares/auth');

router.use(authenticate);

router.get('/settings', notificationsController.getNotificationSettings);
router.put('/settings', notificationsController.updateNotificationSettings);
router.post('/settings', notificationsController.updateNotificationSettings);

router.get('/alerts', notificationsController.getAlerts);
router.patch('/alerts/:id/status', notificationsController.toggleAlertStatus);

module.exports = router;
