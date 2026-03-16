import express from 'express';
import reportPublish from '../services/reportPublish.js';

const router = express.Router();

// Create a new report publish entry
router.route('/create').post(reportPublish.createReportPublish);

// Get all report publish entries
router.route('/getAll').get(reportPublish.getAllReportPublish);


// get all reports to the dropdown
router.route('/getAllReports').get(reportPublish.getAllReports);


// Get report publish by ID
router.route('/get/:id').get(reportPublish.getReportPublishById);

// Update report publish entry
router.route('/update/:id').post(reportPublish.updateReportPublish);

// Delete report publish entry
router.route('/delete/:id').delete(reportPublish.deleteReportPublish);

// Toggle active status
router.route('/toggleActive/:id').post(reportPublish.toggleActiveStatus);

// Manual trigger to send report
router.route('/trigger/:id').post(reportPublish.triggerReportSend);

export default router;
