import express from 'express';
import opsinsightData from '../services/opsinsightData.js';
const router = express.Router();

router.route('/customer').post(opsinsightData.postCustomer);
router.route('/customer').get(opsinsightData.getCustomer);
router.route('/customer/:id').get(opsinsightData.getCustomerById);
router.route('/customer/:id').put(opsinsightData.putCustomer);
router.route('/customer/:id').delete(opsinsightData.deleteCustomer);
router.route('/customer/attributes/:id').get(opsinsightData.getCustomerAttributes);
router.route('/customer/attributes/:id').post(opsinsightData.postCustomerAttributes);
router.route('/customer/byName/:name').get(opsinsightData.getCustomerByName);

export default router;
