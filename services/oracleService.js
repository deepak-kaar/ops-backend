import oracledb from "oracledb";
import dotenv from "dotenv";

dotenv.config();
 
export default async function connectToOracle(req, res) {
  let connection;
  try {
    connection = await oracledb.getConnection({
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
    //   connectString: `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${process.env.DB_CONNECT_STRING.split(':')[0]})(PORT=${process.env.DB_CONNECT_STRING.split(':')[1].split('/')[0]}))(CONNECT_DATA=(SERVICE_NAME=${process.env.DB_CONNECT_STRING.split('/')[1]}))(SECURITY=(ENCRYPTION_CLIENT=REJECTED)(CRYPTO_CHECKSUM_CLIENT=REJECTED)))`
     connectString: '(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=oradbt14)(PORT=1614))(CONNECT_DATA=(SERVICE_NAME=oradbt14))(SECURITY=(ENCRYPTION_CLIENT=REJECTED)(CRYPTO_CHECKSUM_CLIENT=REJECTED)))'
    });
    
    console.log('✅ Connected to Oracle using THIN mode');
    
    const result = await connection.execute('SELECT sysdate FROM dual');
    console.log('Result:', result.rows);
    
    res.json({ success: true, data: result.rows });
    
  } catch (err) {
    console.error('❌ Oracle Connection Error:', err.message);
    res.status(500).json({ error: err.message, code: err.code });
  } finally {
    if (connection) {
      await connection.close();
    }
  }
}
 
