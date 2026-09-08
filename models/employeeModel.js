const { pool } = require("../config/db");

const createEmployeesTable = async () => {
  const query = `
    CREATE TABLE IF NOT EXISTS employees (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      opening_date VARCHAR(20),
      joining_date VARCHAR(20),
      employee_name VARCHAR(160) NOT NULL,
      father_name VARCHAR(160),
      date_of_birth VARCHAR(20),
      mobile_number VARCHAR(30) NOT NULL,
      country VARCHAR(100),
      city VARCHAR(100),
      area VARCHAR(100),
      zone VARCHAR(100),
      cnc_number VARCHAR(60),
      cnc_front_picture TEXT,
      cnc_back_picture TEXT,
      address TEXT,
      department VARCHAR(120),
      designation VARCHAR(120),
      basic_salary VARCHAR(40),
      allowance TEXT,
      deduction TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;
  await pool.query(query);
};

const createEmployee = async ({
  userId,
  openingDate,
  joiningDate,
  employeeName,
  fatherName,
  dateOfBirth,
  mobileNumber,
  country,
  city,
  area,
  zone,
  cncNumber,
  cncFrontPicture,
  cncBackPicture,
  address,
  department,
  designation,
  basicSalary,
  allowance,
  deduction,
}) => {
  const query = `
    INSERT INTO employees (
      user_id, opening_date, joining_date, employee_name, father_name, date_of_birth,
      mobile_number, country, city, area, zone, cnc_number, cnc_front_picture,
      cnc_back_picture, address, department, designation, basic_salary, allowance, deduction
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
    RETURNING *;
  `;
  const values = [
    userId,
    openingDate || null,
    joiningDate || null,
    employeeName,
    fatherName || null,
    dateOfBirth || null,
    mobileNumber,
    country || null,
    city || null,
    area || null,
    zone || null,
    cncNumber || null,
    cncFrontPicture || null,
    cncBackPicture || null,
    address || null,
    department || null,
    designation || null,
    basicSalary || null,
    allowance || null,
    deduction || null,
  ];
  const { rows } = await pool.query(query, values);
  return rows[0] || null;
};

const findEmployeesByUserId = async (userId) => {
  const query = `
    SELECT *
    FROM employees
    WHERE user_id = $1
    ORDER BY id DESC;
  `;
  const { rows } = await pool.query(query, [userId]);
  return rows;
};

const deleteEmployeeByIdAndUserId = async ({ id, userId }) => {
  const query = `
    DELETE FROM employees
    WHERE id = $1
      AND user_id = $2
    RETURNING id;
  `;
  const { rows } = await pool.query(query, [id, userId]);
  return rows[0] || null;
};

const updateEmployeeByIdAndUserId = async ({
  id,
  userId,
  openingDate,
  joiningDate,
  employeeName,
  fatherName,
  dateOfBirth,
  mobileNumber,
  country,
  city,
  area,
  zone,
  cncNumber,
  cncFrontPicture,
  cncBackPicture,
  address,
  department,
  designation,
  basicSalary,
  allowance,
  deduction,
}) => {
  const query = `
    UPDATE employees
    SET opening_date = COALESCE($3, opening_date),
        joining_date = COALESCE($4, joining_date),
        employee_name = COALESCE($5, employee_name),
        father_name = COALESCE($6, father_name),
        date_of_birth = COALESCE($7, date_of_birth),
        mobile_number = COALESCE($8, mobile_number),
        country = COALESCE($9, country),
        city = COALESCE($10, city),
        area = COALESCE($11, area),
        zone = COALESCE($12, zone),
        cnc_number = COALESCE($13, cnc_number),
        cnc_front_picture = COALESCE($14, cnc_front_picture),
        cnc_back_picture = COALESCE($15, cnc_back_picture),
        address = COALESCE($16, address),
        department = COALESCE($17, department),
        designation = COALESCE($18, designation),
        basic_salary = COALESCE($19, basic_salary),
        allowance = COALESCE($20, allowance),
        deduction = COALESCE($21, deduction),
        updated_at = NOW()
    WHERE id = $1
      AND user_id = $2
    RETURNING *;
  `;
  const values = [
    id,
    userId,
    openingDate || null,
    joiningDate || null,
    employeeName || null,
    fatherName || null,
    dateOfBirth || null,
    mobileNumber || null,
    country || null,
    city || null,
    area || null,
    zone || null,
    cncNumber || null,
    cncFrontPicture || null,
    cncBackPicture || null,
    address || null,
    department || null,
    designation || null,
    basicSalary || null,
    allowance || null,
    deduction || null,
  ];
  const { rows } = await pool.query(query, values);
  return rows[0] || null;
};

module.exports = {
  createEmployeesTable,
  createEmployee,
  findEmployeesByUserId,
  deleteEmployeeByIdAndUserId,
  updateEmployeeByIdAndUserId,
};
