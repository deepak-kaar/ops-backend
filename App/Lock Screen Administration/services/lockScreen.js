import { connectToMongoDB } from "../../../config/connection.js";
import LoggerService from "../../../services/logger.service.js";
import { ObjectId } from "mongodb";
import dotenv from "dotenv";
dotenv.config();

const COLLECTION_NAME = "Lock_Screen";

const normalizeRole = (role) =>
  (role || "")
    .toString()
    .toLowerCase()
    .replace(/[\s\-_]/g, "");

const getRoleValue = (roleEntry) =>
  typeof roleEntry === "string" ? roleEntry : (roleEntry && roleEntry.roleName) || "";

const createCategory = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const { categoryName, categoryDescription, isActive, orgId, appId, roles } = req.body;

    if (!categoryName || categoryName.trim() === "") {
      return res.status(400).json({
        token: "400",
        response: "Category name is required and cannot be empty",
      });
    }

    // Check if category with same name already exists
    const existingCategory = await db.collection(COLLECTION_NAME).findOne({
      categoryName: categoryName.trim(),
      orgId: orgId || null,
      appId: appId || null
    });

    if (existingCategory) {
      return res.status(400).json({
        token: "400",
        response: "Category with this name already exists",
      });
    }

    const newObjectId = new ObjectId();
    const normalizedRoles = Array.isArray(roles)
      ? roles.map((role) => ({
          ...role,
          ischeck: role?.ischeck === true
        }))
      : [];

    const categorySchema = {
      _id: newObjectId,
      categoryId: newObjectId.toHexString(),
      categoryName: categoryName.trim(),
      categoryDescription: categoryDescription || "",
      isActive: isActive !== undefined ? isActive : true,
      orgId: orgId || null,
      appId: appId || null,
      roles: normalizedRoles,
      frozenRoles: [],
      createdOn: new Date(),
      updatedOn: new Date()
    };

    const result = await db.collection(COLLECTION_NAME).insertOne(categorySchema);

    await LoggerService.logEvent({
      level: "info",
      category: "LOCK_SCREEN_CREATE",
      action: "CREATE_CATEGORY_SUCCESS",
      user: LoggerService.extractUserInfo(req),
      data: { categoryId: categorySchema.categoryId, categoryName },
      performance: { responseTime: LoggerService.calculateResponseTime(process.hrtime()) }
    }, LoggerService.MODULES.DATABASE_ADMIN);

    return res.json({
      token: "200",
      response: "Category created successfully",
      category: categorySchema,
    });
  } catch (err) {
    await LoggerService.logError({
      level: "error",
      category: "LOCK_SCREEN_CREATE",
      action: "CREATE_CATEGORY_FAILED",
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack }
    }, LoggerService.MODULES.DATABASE_ADMIN);

    console.error("Error creating category:", err);
    return res.status(500).json({
      token: "500",
      response: "Failed to create category",
      error: err.message,
    });
  }
};

const getCategories = async function (req, res, next) {
  const startTime = process.hrtime();
  try {
    const db = await connectToMongoDB();
    const { orgId, appId } = req.query;

    const query = {};
    if (orgId) query.orgId = orgId;
    if (appId) query.appId = appId;

    const categories = await db.collection(COLLECTION_NAME)
      .find(query)
      .sort({ createdOn: -1 })
      .toArray();

    await LoggerService.logEvent({
      level: "info",
      category: "LOCK_SCREEN_READ",
      action: "GET_CATEGORIES_SUCCESS",
      user: LoggerService.extractUserInfo(req),
      data: { count: categories.length },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.DATABASE_ADMIN);

    return res.json({
      token: "200",
      categories: categories,
    });
  } catch (err) {
    await LoggerService.logError({
      level: "error",
      category: "LOCK_SCREEN_READ",
      action: "GET_CATEGORIES_FAILED",
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack }
    }, LoggerService.MODULES.DATABASE_ADMIN);

    console.error("Error fetching categories:", err);
    return res.status(500).json({
      token: "500",
      response: "Failed to fetch categories",
      error: err.message,
    });
  }
};

/**
 * Get categories filtered by user roles.
 * Frontend passes roles from localStorage; backend returns only categories
 * whose roles contain one of these values and adds isFrozenForRole flag.
 */
const getCategoriesByRole = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const { orgId, appId, userRoles, userId } = req.body || {};

    const query = {};
    if (orgId) query.orgId = orgId;
    if (appId) query.appId = appId;

    const categories = await db.collection(COLLECTION_NAME)
      .find(query)
      .sort({ createdOn: -1 })
      .toArray();

    if (!Array.isArray(userRoles) || userRoles.length === 0) {
      return res.json({
        token: "200",
        categories: [],
      });
    }

    const normalizedUserRoles = userRoles.map(normalizeRole);
    const normalizedUserRoleSet = new Set(normalizedUserRoles);

    // Build role -> hierarchyLevel map for current app/org
    const rolesCollectionName = process.env.ROLES_COLLECTION;
    const rolesQuery = {};
    if (appId) rolesQuery.appId = appId;
    if (orgId) rolesQuery.orgId = orgId;

    const rolesForAccess = await db
      .collection(rolesCollectionName)
      .find(rolesQuery)
      .toArray();

    const roleLevelByKey = new Map();
    for (const role of rolesForAccess) {
      const key = normalizeRole(role?.roleName || "");
      if (!key) continue;
      const level = Number(role?.hierarchyLevel);
      if (Number.isFinite(level)) {
        roleLevelByKey.set(key, level);
      }
    }

    let userAccessLevel = 0;

    if (userId) {
      let userObjectId = null;
      if (ObjectId.isValid(userId)) {
        userObjectId = new ObjectId(userId);
      }

      const loginCollection = db.collection("login");
      const loginDoc = userObjectId
        ? await loginCollection.findOne({ _id: userObjectId })
        : await loginCollection.findOne({ _id: userId });

      const loginRoleId = loginDoc?.roleId;
      if (loginRoleId) {
        console.log ("role id"+loginRoleId);
        const roleDoc = await db.collection(rolesCollectionName).findOne({ roleId: loginRoleId });
        console.log("roleDoc.hierarchyLevel", roleDoc?.hierarchyLevel);
        const levelFromId = Number(roleDoc?.hierarchyLevel);
        if (Number.isFinite(levelFromId)) {
          userAccessLevel = levelFromId;
        }
      }
    }

    if (!Number.isFinite(userAccessLevel) || userAccessLevel === 0) {
      for (const roleName of normalizedUserRoles) {
        const level = roleLevelByKey.get(roleName);
        if (Number.isFinite(level) && level > userAccessLevel) {
          userAccessLevel = level;
        }
      }
    }

    // --- Step 1: Check page-level access via Template_Mapping assignedRoles ---
    // Fetch roles collection to build pageRolesMap (same logic as get_template_mappings)
    const templateMappingCollectionName = process.env.TEMPLATE_MAPPING_COLLECTION;

    // Get all roles that have assignedPages
    const rolesWithPages = await db
      .collection(rolesCollectionName)
      .find({ assignedPages: { $exists: true, $ne: [] } })
      .toArray();

    // Build a map: pageId (mappingId / _id string) -> [roles...]
    const pageRolesMap = new Map();

    for (const role of rolesWithPages) {
      const assignedPages = Array.isArray(role.assignedPages)
        ? role.assignedPages
        : [];

      for (const page of assignedPages) {
        if (!page || !page._id) continue;
        const pageId = page._id.toString();

        if (!pageRolesMap.has(pageId)) {
          pageRolesMap.set(pageId, []);
        }

        pageRolesMap.get(pageId).push({
          roleId: role.roleId,
          roleName: role.roleName,
          roleDescription: role.roleDescription,
        });
      }
    }

    // Fetch all template mappings for the given appId/orgId
    const tmQuery = {};
    if (appId) tmQuery.appId = appId;
    if (orgId) tmQuery.orgId = orgId;

    const templateMappings = await db
      .collection(templateMappingCollectionName)
      .find(tmQuery)
      .toArray();

    // Build sets of existing page mapping/template IDs and those accessible by user role
    const existingTemplateIds = new Set();
    const existingMappingIds = new Set();
    const accessibleTemplateIds = new Set();
    const accessibleMappingIds = new Set();

    for (const mapping of templateMappings) {
      const mappingId = mapping._id ? mapping._id.toString() : "";
      if (mappingId) {
        existingMappingIds.add(String(mappingId));
      }
      if (mapping.templateId != null) {
        existingTemplateIds.add(String(mapping.templateId));
      }

      const assignedRoles = pageRolesMap.get(mappingId) || [];

      // If no roles are assigned to this page, skip it (user should not see it)
      if (!assignedRoles || assignedRoles.length === 0) {
        continue;
      }

      // Check if user has at least one matching role
      const hasAccess = assignedRoles.some((role) => {
        const name = role?.roleName || role?.name || "";
        return normalizedUserRoles.includes(normalizeRole(name));
      });

      if (hasAccess) {
        if (mapping.templateId != null) {
          accessibleTemplateIds.add(String(mapping.templateId));
        }
        if (mappingId) {
          accessibleMappingIds.add(String(mappingId));
        }
      }
    }

    // --- Step 2: Filter categories first by template mapping existence + access ---
    const templateFilteredCategories = categories
      .filter((cat) => {
        const catTemplateId = cat.templateId != null ? String(cat.templateId) : "";
        const catMappingId = cat.mappingId != null
          ? String(cat.mappingId)
          : (cat.pageId != null ? String(cat.pageId) : "");

        const attrMappings = Array.isArray(cat.attributeMappings) ? cat.attributeMappings : [];
        const attrPageIds = attrMappings
          .map((attr) => attr?.pageMappingId ?? attr?.pageMapping_id ?? attr?.mappingId ?? attr?.pageId)
          .filter((v) => v != null)
          .map((v) => String(v));
        const attrTemplateIds = attrMappings
          .map((attr) => attr?.templateId)
          .filter((v) => v != null)
          .map((v) => String(v));

        const hasAnyPageReference =
          Boolean(catTemplateId) ||
          Boolean(catMappingId) ||
          attrPageIds.length > 0 ||
          attrTemplateIds.length > 0;

        if (!hasAnyPageReference) {
          // Not linked to template mapping page => exclude.
          return false;
        }

        const isLinkedToExistingTemplateMapping =
          (catTemplateId && existingTemplateIds.has(catTemplateId)) ||
          (catMappingId && existingMappingIds.has(catMappingId)) ||
          attrTemplateIds.some((id) => existingTemplateIds.has(id)) ||
          attrPageIds.some((id) => existingMappingIds.has(id));

        if (!isLinkedToExistingTemplateMapping) {
          // Page/template reference does not exist in Template_Mapping => exclude.
          return false;
        }

        if (catTemplateId && accessibleTemplateIds.has(catTemplateId)) return true;
        if (catMappingId && accessibleMappingIds.has(catMappingId)) return true;
        if (attrTemplateIds.some((id) => accessibleTemplateIds.has(id))) return true;
        if (attrPageIds.some((id) => accessibleMappingIds.has(id))) return true;

        // Category is linked to one or more pages/templates, but user has no access.
        return false;
      });

    // --- Step 3: With template-filtered result, apply Lock_Screen role filter ---
    const roleFilteredCategories = templateFilteredCategories
      .filter((cat) => {
        const catRoles = Array.isArray(cat.roles) ? cat.roles : [];
        return catRoles.some((r) =>
          normalizedUserRoles.includes(normalizeRole(getRoleValue(r)))
        );
      });

    // Enrich roles array with hierarchyLevel from Roles collection
    const roleDocByRoleId = new Map();
    for (const role of rolesForAccess || []) {
      if (role?.roleId) roleDocByRoleId.set(role.roleId, role);
    }

    const filtered = roleFilteredCategories
      .map((cat) => {
        const roles = Array.isArray(cat.roles) ? cat.roles : [];
        const enrichedRoles = roles.map((r) => {
          const roleId = r?.roleId;
          const roleDoc = roleId ? roleDocByRoleId.get(roleId) : null;
          const hierarchyLevel = roleDoc?.hierarchyLevel;
          return {
            ...r,
            hierarchyLevel
          };
        });
        const attrMappings = Array.isArray(cat.attributeMappings) ? cat.attributeMappings : [];
        const filteredAttributeMappings = attrMappings.filter((attr) => {
          const attrPageId = attr?.pageMappingId ?? attr?.pageMapping_id ?? attr?.mappingId ?? attr?.pageId;
          const attrTemplateId = attr?.templateId;

          const hasAttrPageRef = attrPageId != null;
          const hasAttrTemplateRef = attrTemplateId != null;

          if (!hasAttrPageRef && !hasAttrTemplateRef) return true;
          if (hasAttrPageRef && accessibleMappingIds.has(String(attrPageId))) return true;
          if (hasAttrTemplateRef && accessibleTemplateIds.has(String(attrTemplateId))) return true;

          return false;
        });

        const isFrozenForRole = (cat.roles || []).some((r) => {
          const name = getRoleValue(r);
          const key = normalizeRole(name);
          if (!normalizedUserRoleSet.has(key)) return false;
          return r?.ischeck === true;
        });
        return {
          ...cat,
          roles: enrichedRoles,
          attributeMappings: filteredAttributeMappings,
          isFrozenForRole,
        };
      });

    return res.json({
      token: "200",
      categories: filtered,
      userAccessLevel
    });
  } catch (err) {
    console.error("Error fetching categories by role:", err);
    return res.status(500).json({
      token: "500",
      response: "Failed to fetch categories by role",
      error: err.message,
    });
  }
};

/**
 * Update frozen/unfrozen state of categories for a specific role.
 * Frontend sends category IDs that should be frozen for this role.
 */
const updateFreezeForRole = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const { appId, orgId, roleName, roleId, userId, categoryIds } = req.body || {};

    if (!roleName || roleName.trim() === "") {
      return res.status(400).json({
        token: "400",
        response: "roleName is required",
      });
    }

    if (!roleId) {
      return res.status(400).json({
        token: "400",
        response: "roleId is required",
      });
    }
    if (!userId) {
      return res.status(400).json({
        token: "400",
        response: "userId is required",
      });
    }

    const roleKey = normalizeRole(roleName);

    const baseQuery = {};
    if (appId) baseQuery.appId = appId;
    if (orgId) baseQuery.orgId = orgId;

    const rolesCollectionName = process.env.ROLES_COLLECTION;
    const rolesCollection = db.collection(rolesCollectionName);

    let userObjectId = null;
    if (ObjectId.isValid(userId)) {
      userObjectId = new ObjectId(userId);
    }
    const loginCollection = db.collection("login");
    const loginDoc = userObjectId
      ? await loginCollection.findOne({ _id: userObjectId })
      : await loginCollection.findOne({ _id: userId });
    const loginRoleId = loginDoc?.roleId;
    if (!loginRoleId) {
      return res.status(404).json({
        token: "404",
        response: "Login roleId not found",
      });
    }
    const roleDoc = await rolesCollection.findOne({ roleId: loginRoleId });

    if (!roleDoc) {
      return res.status(404).json({
        token: "404",
        response: "Role not found",
      });
    }

    const hierarchyLevel = Number(roleDoc.hierarchyLevel);
    if (!Number.isFinite(hierarchyLevel)) {
      return res.status(400).json({
        token: "400",
        response: "hierarchyLevel not found for role",
      });
    }

    const targetRoleDoc = await rolesCollection.findOne({ roleId: roleId });
    if (!targetRoleDoc) {
      return res.status(404).json({
        token: "404",
        response: "Selected role not found",
      });
    }
    const targetHierarchyLevel = Number(targetRoleDoc.hierarchyLevel);
    if (!Number.isFinite(targetHierarchyLevel)) {
      return res.status(400).json({
        token: "400",
        response: "hierarchyLevel not found for selected role",
      });
    }

    if (hierarchyLevel < targetHierarchyLevel) {
      return res.status(403).json({
        token: "403",
        response: "Insufficient hierarchy level for selected role",
      });
    }

   const accessLevel = targetHierarchyLevel ;


    const ids = Array.isArray(categoryIds) ? categoryIds : [];
    const objectIds = ids
      .filter((id) => !!id)
      .map((id) => {
        try {
          return new ObjectId(id);
        } catch {
          return null;
        }
      })
      .filter((id) => id !== null);

    if (objectIds.length > 0) {
      await db.collection(COLLECTION_NAME).updateMany(
        { ...baseQuery, _id: { $in: objectIds } },
        { $set: { accessLevel: accessLevel, accessRoleId: roleId, updatedOn: new Date(), "roles.$[r].ischeck": true } },
        { arrayFilters: [{ $or: [{ "r.roleId": roleId }, { "r.roleName": roleName }] }] }
      );
    }

    // For categories previously set by this role column but now unselected:
    // set accessLevel to the selected role's hierarchyLevel and clear accessRoleId
    const roleElemMatch = {
      $or: [{ roleId: roleId }, { roleName: roleName }],
      ischeck: true
    };
    const notInQuery =
      objectIds.length > 0
        ? { _id: { $nin: objectIds }, roles: { $elemMatch: roleElemMatch } }
        : { roles: { $elemMatch: roleElemMatch } };

    const unselectedCategories = await db
      .collection(COLLECTION_NAME)
      .find({ ...baseQuery, ...notInQuery })
      .toArray();

    if (unselectedCategories.length > 0) {
      const roleIds = new Set();
      for (const cat of unselectedCategories) {
        for (const r of cat.roles || []) {
          if (r?.roleId) roleIds.add(r.roleId);
        }
      }

      const roleDocs = roleIds.size
        ? await rolesCollection.find({ roleId: { $in: Array.from(roleIds) } }).toArray()
        : [];
      const hierarchyByRoleId = new Map(roleDocs.map((r) => [r.roleId, Number(r.hierarchyLevel)]));

      for (const cat of unselectedCategories) {
        const lowerLevels = [];
        for (const r of cat.roles || []) {
          const level = hierarchyByRoleId.get(r?.roleId);
          if (Number.isFinite(level) && level < hierarchyLevel) {
            lowerLevels.push(level);
          }
        }

        const nextLower =
          lowerLevels.length > 0 ? Math.max(...lowerLevels) : undefined;

        const newAccessLevel = Number.isFinite(nextLower)
          ? nextLower
          : cat.accessLevel;

        await db.collection(COLLECTION_NAME).updateOne(
          { _id: cat._id },
          {
            $set: {
              accessLevel: newAccessLevel,
              updatedOn: new Date(),
              "roles.$[r].ischeck": false
            },
            $unset: { accessRoleId: "" }
          },
          { arrayFilters: [{ $or: [{ "r.roleId": roleId }, { "r.roleName": roleName }] }] }
        );
      }
    }

    const allCategories = await db.collection(COLLECTION_NAME)
      .find(baseQuery)
      .sort({ createdOn: -1 })
      .toArray();

    const filteredForRole = allCategories
      .filter((cat) => {
        const catRoles = Array.isArray(cat.roles) ? cat.roles : [];
        return catRoles.some((r) => normalizeRole(getRoleValue(r)) === roleKey);
      })
      .map((cat) => {
        const isFrozenForRole = (cat.roles || []).some((r) => {
          const name = getRoleValue(r);
          return normalizeRole(name) === roleKey && r?.ischeck === true;
        });
        return { ...cat, isFrozenForRole };
      });

    return res.json({
      token: "200",
      response: "Freeze state updated successfully",
      categories: filteredForRole,
    });
  } catch (err) {
    console.error("Error updating freeze state:", err);
    return res.status(500).json({
      token: "500",
      response: "Failed to update freeze state",
      error: err.message,
    });
  }
};

const getCategoryById = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        token: "400",
        response: "Invalid category ID",
      });
    }

    const category = await db.collection(COLLECTION_NAME).findOne({
      _id: new ObjectId(id)
    });

    if (!category) {
      return res.status(404).json({
        token: "404",
        response: "Category not found",
      });
    }

    return res.json({
      token: "200",
      category: category,
    });
  } catch (err) {
    console.error("Error fetching category:", err);
    return res.status(500).json({
      token: "500",
      response: "Failed to fetch category",
      error: err.message,
    });
  }
};

const updateCategory = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const { id } = req.params;
    const { categoryName, categoryDescription, isActive, roles } = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        token: "400",
        response: "Invalid category ID",
      });
    }

    if (!categoryName || categoryName.trim() === "") {
      return res.status(400).json({
        token: "400",
        response: "Category name is required and cannot be empty",
      });
    }

    // Check if another category with same name exists (excluding current one)
    const existingCategory = await db.collection(COLLECTION_NAME).findOne({
      categoryName: categoryName.trim(),
      _id: { $ne: new ObjectId(id) }
    });

    if (existingCategory) {
      return res.status(400).json({
        token: "400",
        response: "Category with this name already exists",
      });
    }

    const updateData = {
      categoryName: categoryName.trim(),
      categoryDescription: categoryDescription || "",
      isActive: isActive !== undefined ? isActive : true,
      roles: Array.isArray(roles) ? roles : [],
      updatedOn: new Date()
    };

    const result = await db.collection(COLLECTION_NAME).updateOne(
      { _id: new ObjectId(id) },
      { $set: updateData }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({
        token: "404",
        response: "Category not found",
      });
    }

    const updatedCategory = await db.collection(COLLECTION_NAME).findOne({
      _id: new ObjectId(id)
    });

    await LoggerService.logEvent({
      level: "info",
      category: "LOCK_SCREEN_UPDATE",
      action: "UPDATE_CATEGORY_SUCCESS",
      user: LoggerService.extractUserInfo(req),
      data: { categoryId: id, categoryName },
      performance: { responseTime: LoggerService.calculateResponseTime(process.hrtime()) }
    }, LoggerService.MODULES.DATABASE_ADMIN);

    return res.json({
      token: "200",
      response: "Category updated successfully",
      category: updatedCategory,
    });
  } catch (err) {
    await LoggerService.logError({
      level: "error",
      category: "LOCK_SCREEN_UPDATE",
      action: "UPDATE_CATEGORY_FAILED",
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack }
    }, LoggerService.MODULES.DATABASE_ADMIN);

    console.error("Error updating category:", err);
    return res.status(500).json({
      token: "500",
      response: "Failed to update category",
      error: err.message,
    });
  }
};

const deleteCategory = async function (req, res, next) {
  try {
    const db = await connectToMongoDB();
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        token: "400",
        response: "Invalid category ID",
      });
    }

    const result = await db.collection(COLLECTION_NAME).deleteOne({
      _id: new ObjectId(id)
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({
        token: "404",
        response: "Category not found",
      });
    }

    await LoggerService.logEvent({
      level: "info",
      category: "LOCK_SCREEN_DELETE",
      action: "DELETE_CATEGORY_SUCCESS",
      user: LoggerService.extractUserInfo(req),
      data: { categoryId: id },
      performance: { responseTime: LoggerService.calculateResponseTime(process.hrtime()) }
    }, LoggerService.MODULES.DATABASE_ADMIN);

    return res.json({
      token: "200",
      response: "Category deleted successfully",
    });
  } catch (err) {
    await LoggerService.logError({
      level: "error",
      category: "LOCK_SCREEN_DELETE",
      action: "DELETE_CATEGORY_FAILED",
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack }
    }, LoggerService.MODULES.DATABASE_ADMIN);

    console.error("Error deleting category:", err);
    return res.status(500).json({
      token: "500",
      response: "Failed to delete category",
      error: err.message,
    });
  }
};

const mapAttributesToCategory = async function (req, res, next) {
  const startTime = process.hrtime();
  try {
    const db = await connectToMongoDB();
    const { id } = req.params;
    const { attributeMappings } = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        token: "400",
        response: "Invalid category ID",
      });
    }

    if (!attributeMappings || !Array.isArray(attributeMappings)) {
      return res.status(400).json({
        token: "400",
        response: "Attribute mappings array is required",
      });
    }

    // Validate that category exists
    const category = await db.collection(COLLECTION_NAME).findOne({
      _id: new ObjectId(id)
    });

    if (!category) {
      return res.status(404).json({
        token: "404",
        response: "Category not found",
      });
    }

    // Validate attribute mappings structure
    for (const mapping of attributeMappings) {
      if (!mapping.attributeId || !mapping.attributeName) {
        return res.status(400).json({
          token: "400",
          response: "Each attribute mapping must have attributeId and attributeName",
        });
      }
    }

    // Update category with attribute mappings
    // Merge with existing mappings if they exist, or replace them
    const updateData = {
      attributeMappings: attributeMappings,
      updatedOn: new Date()
    };

    const result = await db.collection(COLLECTION_NAME).updateOne(
      { _id: new ObjectId(id) },
      { $set: updateData }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({
        token: "404",
        response: "Category not found",
      });
    }

    const updatedCategory = await db.collection(COLLECTION_NAME).findOne({
      _id: new ObjectId(id)
    });

    await LoggerService.logEvent({
      level: "info",
      category: "LOCK_SCREEN_UPDATE",
      action: "MAP_ATTRIBUTES_TO_CATEGORY_SUCCESS",
      user: LoggerService.extractUserInfo(req),
      data: { 
        categoryId: id, 
        categoryName: category.categoryName,
        attributeCount: attributeMappings.length 
      },
      performance: { responseTime: LoggerService.calculateResponseTime(startTime) }
    }, LoggerService.MODULES.DATABASE_ADMIN);

    return res.json({
      token: "200",
      response: "Attributes mapped to category successfully",
      category: updatedCategory,
      attributeMappings: attributeMappings
    });
  } catch (err) {
    await LoggerService.logError({
      level: "error",
      category: "LOCK_SCREEN_UPDATE",
      action: "MAP_ATTRIBUTES_TO_CATEGORY_FAILED",
      user: LoggerService.extractUserInfo(req),
      error: { message: err.message, stack: err.stack }
    }, LoggerService.MODULES.DATABASE_ADMIN);

    console.error("Error mapping attributes to category:", err);
    return res.status(500).json({
      token: "500",
      response: "Failed to map attributes to category",
      error: err.message,
    });
  }
};

export default {
  createCategory,
  getCategories,
  getCategoriesByRole,
  updateFreezeForRole,
  getCategoryById,
  updateCategory,
  deleteCategory,
  mapAttributesToCategory
};
