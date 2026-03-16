import express from 'express';
// import pdfReport from '../../services/PDFReports/PDFReport/PDF.js';
import pdfReport from '../services/PDF.js';
const router = express.Router();
    
router.route('/generatePDFFromHtml').post(pdfReport.generate_pdfReport);
router.route('/storePDFReport').post(pdfReport.store_pdfReport);
router.route('/autogeneratepdfreport').post(pdfReport.auto_generate_pdfReport);
router.route('/getPdfReports').get(pdfReport.getReportsHistory);
router.route('/sendPdfAsMail').post(pdfReport.sendEmail);

export default router;
// export default router;