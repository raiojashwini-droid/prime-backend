const reportsService = require('./reports.service');

async function getReports(req, res, next) {
  try {
    const { dateRange, vehicleId } = req.query;
    const data = await reportsService.getReportsData({ dateRange, vehicleId });
    return res.status(200).json({
      success: true,
      data
    });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  getReports
};
