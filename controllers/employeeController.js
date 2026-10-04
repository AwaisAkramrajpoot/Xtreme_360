const {
  createEmployee,
  findEmployeesByUserId,
  deleteEmployeeByIdAndUserId,
  updateEmployeeByIdAndUserId,
} = require("../models/employeeModel");
const { sendSuccess, sendError } = require("../utils/response");
const { deleteToBin } = require("../models/recycleBinModel");

const toAbsoluteImageUrl = (req, imagePath) => {
  if (!imagePath) return null;
  if (imagePath.startsWith("http://") || imagePath.startsWith("https://")) return imagePath;
  const baseUrl = process.env.FILE_BASE_URL || `${req.protocol}://${req.get("host")}`;
  return `${baseUrl}${imagePath}`;
};

const mapEmployeeResponse = (req, employee) => ({
  ...employee,
  cnc_front_picture: toAbsoluteImageUrl(req, employee.cnc_front_picture),
  cnc_back_picture: toAbsoluteImageUrl(req, employee.cnc_back_picture),
});

const addEmployee = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const files = req.files || {};

    const employeeName = (req.body.employee_name || "").trim();
    const mobileNumber = (req.body.mobile_number || "").trim();

    if (!employeeName || !mobileNumber) {
      return sendError(res, { statusCode: 400, message: "employee_name and mobile_number are required" });
    }

    const frontFile = files.cnc_front_picture?.[0];
    const backFile = files.cnc_back_picture?.[0];

    const employee = await createEmployee({
      userId,
      openingDate: (req.body.opening_date || "").trim(),
      joiningDate: (req.body.joining_date || "").trim(),
      employeeName,
      fatherName: (req.body.father_name || "").trim(),
      dateOfBirth: (req.body.date_of_birth || "").trim(),
      mobileNumber,
      country: (req.body.country || "").trim(),
      city: (req.body.city || "").trim(),
      area: (req.body.area || "").trim(),
      zone: (req.body.zone || "").trim(),
      cncNumber: (req.body.cnc_number || "").trim(),
      cncFrontPicture: frontFile ? `/uploads/employees/${frontFile.filename}` : null,
      cncBackPicture: backFile ? `/uploads/employees/${backFile.filename}` : null,
      address: (req.body.address || "").trim(),
      department: (req.body.department || "").trim(),
      designation: (req.body.designation || "").trim(),
      basicSalary: (req.body.basic_salary || "").trim(),
      allowance: (req.body.allowance || "").trim(),
      deduction: (req.body.deduction || "").trim(),
    });

    return sendSuccess(res, {
      statusCode: 201,
      message: "Employee added successfully",
      data: mapEmployeeResponse(req, employee || {}),
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to add employee" });
  }
};

const getEmployees = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const employees = await findEmployeesByUserId(userId);
    return sendSuccess(res, {
      message: "Employees fetched successfully",
      data: employees.map((employee) => mapEmployeeResponse(req, employee)),
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to fetch employees" });
  }
};

const deleteEmployee = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.employeeId || 0);
    if (!id) {
      return sendError(res, { statusCode: 400, message: "Invalid employee id" });
    }

    const deleted = await deleteToBin({ userId, entityType: "employee", id });
    if (!deleted) {
      return sendError(res, { statusCode: 404, message: "Employee not found" });
    }

    return sendSuccess(res, {
      message: "Employee deleted successfully",
      data: {},
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to delete employee" });
  }
};

const updateEmployee = async (req, res) => {
  try {
    const userId = String(req.user?.id || "");
    const id = Number(req.params.employeeId || 0);
    const files = req.files || {};

    if (!id) {
      return sendError(res, { statusCode: 400, message: "Invalid employee id" });
    }

    const employeeName = (req.body.employee_name || "").trim();
    const mobileNumber = (req.body.mobile_number || "").trim();

    if (!employeeName || !mobileNumber) {
      return sendError(res, { statusCode: 400, message: "employee_name and mobile_number are required" });
    }

    const frontFile = files.cnc_front_picture?.[0];
    const backFile = files.cnc_back_picture?.[0];

    const employee = await updateEmployeeByIdAndUserId({
      id,
      userId,
      openingDate: (req.body.opening_date || "").trim(),
      joiningDate: (req.body.joining_date || "").trim(),
      employeeName,
      fatherName: (req.body.father_name || "").trim(),
      dateOfBirth: (req.body.date_of_birth || "").trim(),
      mobileNumber,
      country: (req.body.country || "").trim(),
      city: (req.body.city || "").trim(),
      area: (req.body.area || "").trim(),
      zone: (req.body.zone || "").trim(),
      cncNumber: (req.body.cnc_number || "").trim(),
      cncFrontPicture: frontFile ? `/uploads/employees/${frontFile.filename}` : null,
      cncBackPicture: backFile ? `/uploads/employees/${backFile.filename}` : null,
      address: (req.body.address || "").trim(),
      department: (req.body.department || "").trim(),
      designation: (req.body.designation || "").trim(),
      basicSalary: (req.body.basic_salary || "").trim(),
      allowance: (req.body.allowance || "").trim(),
      deduction: (req.body.deduction || "").trim(),
    });

    if (!employee) {
      return sendError(res, { statusCode: 404, message: "Employee not found" });
    }

    return sendSuccess(res, {
      message: "Employee updated successfully",
      data: mapEmployeeResponse(req, employee),
    });
  } catch (error) {
    return sendError(res, { statusCode: 500, message: error.message || "Failed to update employee" });
  }
};

module.exports = {
  addEmployee,
  getEmployees,
  deleteEmployee,
  updateEmployee,
};
