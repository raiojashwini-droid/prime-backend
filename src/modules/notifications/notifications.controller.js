const notificationsService = require('./notifications.service');

async function getNotificationSettings(req, res, next) {
  try {
    const data = await notificationsService.getNotificationSettings();
    return res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function updateNotificationSettings(req, res, next) {
  try {
    const userId = req.user?.id || 1;
    const data = await notificationsService.updateNotificationSettings(req.body, userId);
    return res.status(200).json({
      success: true,
      data,
      message: 'Notification preferences saved to database'
    });
  } catch (error) {
    next(error);
  }
}

async function getAlerts(req, res, next) {
  try {
    const onlyUnresolved = req.query.unresolved === 'true';
    const sync = req.query.sync !== 'false';
    const data = await notificationsService.getAlerts({ onlyUnresolved, sync });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function toggleAlertStatus(req, res, next) {
  try {
    const userId = req.user?.id || 1;
    const { resolved } = req.body || {};
    const data = await notificationsService.toggleAlertStatus(req.params.id, resolved, userId);
    return res.status(200).json({
      success: true,
      data,
      message: 'Alert status updated in database'
    });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  getNotificationSettings,
  updateNotificationSettings,
  getAlerts,
  toggleAlertStatus
};
