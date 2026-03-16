// Modified calculation.js with optimized topological order storage

import { connectToMongoDB } from "../../../config/connection.js";
import { ObjectId } from "mongodb";
import { create, all, log, log10 } from "mathjs";
import vm from "vm";
const math = create(all);

/**
 * Retrieve a calculation by ID
 */
async function getCalculation(calculationId) {
  try {
    const db = await connectToMongoDB();
    const collectionName = process.env.CALCULATION_STEPS_COLLECTION;

    if (!ObjectId.isValid(calculationId)) {
      return null;
    }

    const calcjson = await db
      .collection(collectionName)
      .find({ calculationId })
      .toArray();

    return calcjson.length > 0 ? calcjson : null;
  } catch (err) {
    throw err;
  }
}

/**
 * Segregate operations into logical groups
 */
async function segregateOperations(calcStepsList) {
  const db = await connectToMongoDB();
  const stepCollection = db.collection(
    process.env.CALCULATION_STEPS_COLLECTION
  );

  if (!Array.isArray(calcStepsList)) return [];

  // Sort by order
  const sortedSteps = [...calcStepsList].sort((a, b) => a.order - b.order);

  const result = [];
  let currentGroup = [];
  let i = 0;

  while (i < sortedSteps.length) {
    const current = sortedSteps[i];

    // Skip "* 0" operations
    if (
      current.operator === "*" &&
      Number(current.constValue) === 0 &&
      current.attribute === ""
    ) {
      i++;
      continue;
    }

    // If current is "S with attribute" (trigger condition)
    if (current.operator === "S" && current.attribute) {
      currentGroup.push(current);

      // Include next if it's "S with register and no attribute"
      const next = sortedSteps[i + 1];
      if (
        next &&
        next.operator === "S" &&
        next.register &&
        (!next.attribute || next.attribute === "")
      ) {
        currentGroup.push(next);
        i++; // Consume next
      }

      result.push(currentGroup);
      currentGroup = [];
      i++;
      continue;
    }

    // Regular step
    currentGroup.push(current);
    i++;

    // If next is trigger condition ("S" with attribute), finalize group
    const next = sortedSteps[i];
    if (current.operator === "S" && next?.attribute) {
      result.push(currentGroup);
      currentGroup = [];
    }
  }

  if (currentGroup.length) {
    result.push(currentGroup);
  }

  const bulkOps = [];

  result.forEach((group, stepIndex) => {
    const stepNumber = stepIndex + 1;

    group.forEach((obj) => {
      bulkOps.push({
        updateOne: {
          filter: { _id: obj._id },
          update: { $set: { step: stepNumber } },
        },
      });
    });
  });

  if (bulkOps.length > 0) {
    await stepCollection.bulkWrite(bulkOps, { ordered: false });
  }

  return result;
}

/**
 * Detect cycles in the dependency graph
 */
function detectCyclesInGraph(graph) {
  const cycles = [];
  const cycleSet = new Set(); // Track unique cycles to avoid duplicates

  function normalizeCycle(cycle) {
    // Normalize cycle by starting from the lexicographically smallest node
    // This ensures the same cycle is always represented the same way
    if (cycle.length === 0) return '';
    // Remove the duplicate last node (it's the same as first to close the cycle)
    const cycleNodes = cycle.slice(0, -1);
    if (cycleNodes.length === 0) return JSON.stringify(cycle);
    
    // Find the lexicographically smallest node
    const minIndex = cycleNodes.reduce((minIdx, node, idx) => 
      node < cycleNodes[minIdx] ? idx : minIdx, 0
    );
    
    // Rotate to start from the smallest node
    const normalized = cycleNodes.slice(minIndex).concat(cycleNodes.slice(0, minIndex));
    return JSON.stringify(normalized);
  }

  function dfs(node, visited, stack, path) {
    if (stack.has(node)) {
      // Found cycle - extract the cycle from the path
      const cycleStart = path.indexOf(node);
      const cycle = path.slice(cycleStart).concat([node]);
      const cycleKey = normalizeCycle(cycle);
      
      // Only add if we haven't seen this cycle before
      if (!cycleSet.has(cycleKey)) {
        cycleSet.add(cycleKey);
        cycles.push(cycle);
      }
      return;
    }

    if (visited.has(node)) return;

    visited.add(node);
    stack.add(node);
    path.push(node);
    
    const dependents = graph.dependentMap[node] || [];
    for (const dependent of dependents) {
      dfs(dependent, visited, stack, path);
    }

    // Backtrack
    stack.delete(node);
    path.pop();
    visited.delete(node); // Allow revisiting for finding all cycles
  }

  // Run DFS from each node to find all possible cycles
  for (const node of graph.nodes) {
    const visited = new Set();
    const stack = new Set();
    const path = [];
    dfs(node, visited, stack, path);
  }

  // Filter out invalid cycles and sub-cycles
  const filteredCycles = [];
  
  for (const cycle of cycles) {
    // Validate that each edge in the cycle actually exists in the graph
    let isValidCycle = true;
    for (let i = 0; i < cycle.length - 1; i++) {
      const fromNode = cycle[i];
      const toNode = cycle[i + 1];
      const dependents = graph.dependentMap[fromNode] || [];
      
      // Check if the edge fromNode -> toNode actually exists
      if (!dependents.includes(toNode)) {
        isValidCycle = false;
        break;
      }
    }
    
    if (!isValidCycle) {
      continue; // Skip invalid cycles
    }
    
    // Check if this cycle is a sub-cycle of another cycle
    const cycleNodes = new Set(cycle.slice(0, -1)); // Remove duplicate last node
    let isSubCycle = false;
    
    for (const otherCycle of cycles) {
      if (cycle === otherCycle) continue; // Skip self
      
      // Validate other cycle first
      let isOtherValid = true;
      for (let i = 0; i < otherCycle.length - 1; i++) {
        const fromNode = otherCycle[i];
        const toNode = otherCycle[i + 1];
        const dependents = graph.dependentMap[fromNode] || [];
        if (!dependents.includes(toNode)) {
          isOtherValid = false;
          break;
        }
      }
      if (!isOtherValid) continue;
      
      const otherCycleNodes = new Set(otherCycle.slice(0, -1));
      
      // If all nodes of this cycle are in the other cycle and other cycle is larger
      if (cycleNodes.size < otherCycleNodes.size) {
        const allNodesInOther = Array.from(cycleNodes).every(node => otherCycleNodes.has(node));
        if (allNodesInOther) {
          // Check if the edges of this cycle are also in the other cycle
          const cycleEdges = new Set();
          for (let i = 0; i < cycle.length - 1; i++) {
            cycleEdges.add(`${cycle[i]}->${cycle[i + 1]}`);
          }
          
          const otherCycleEdges = new Set();
          for (let i = 0; i < otherCycle.length - 1; i++) {
            otherCycleEdges.add(`${otherCycle[i]}->${otherCycle[i + 1]}`);
          }
          
          // If all edges of this cycle are in the other cycle, it's a sub-cycle
          const allEdgesInOther = Array.from(cycleEdges).every(edge => otherCycleEdges.has(edge));
          if (allEdgesInOther) {
            isSubCycle = true;
            break;
          }
        }
      }
    }
    
    if (!isSubCycle) {
      filteredCycles.push(cycle);
    }
  }

  return filteredCycles;
}

/**
 * Perform topological sort on the graph
 */
function topologicalSort(graph) {
  const result = [];
  const visited = new Set();
  const temp = new Set(); // For cycle detection during sort

  function visit(node) {
    if (temp.has(node)) {
      throw new Error(`Cycle detected involving ${node}`);
    }

    if (visited.has(node)) return;

    temp.add(node);

    // Visit all dependencies first
    const dependencies = graph.dependencyMap[node]?.inputs || [];
    for (const dependency of dependencies) {
      visit(dependency);
    }

    temp.delete(node);
    visited.add(node);
    result.push(node);
  }

  // Try to visit each node
  for (const node of graph.nodes) {
    if (!visited.has(node)) {
      visit(node);
    }
  }

  return result;
}

/**
 * Generate a compact hash representation of the graph structure
 * This helps efficiently detect changes in graph structure
 */
function generateGraphHash(graph) {
  // Sort edges to ensure consistent ordering
  const sortedEdges = [...graph.edges].sort((a, b) =>
    a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])
  );

  // Create a compact representation
  return sortedEdges.map((edge) => `${edge[0]}->${edge[1]}`).join(";");
}

/**
 * Generate a unique identifier for a set of nodes
 */
function generateGraphId(nodes) {
  // Sort nodes for consistent ID
  return Array.from(nodes).sort().join("_");
}

/**
 * Store the topological ordering in MongoDB with optimized document structure
 * Updates the existing document rather than creating a new one
 */
async function storeTopologicalOrder(
  graph,
  sortedAttributes,
  changedAttributes = []
) {
  try {
    const db = await connectToMongoDB();
    const topoOrderCollection = db.collection(process.env.CALCULATION_CACHE);

    // Create a unique identifier for this graph based on included nodes
    const graphId = generateGraphId(graph.nodes);

    // Generate a compact hash of the graph structure
    const edgesHash = generateGraphHash(graph);

    // Create dependency maps for quick lookups
    const dependencyMaps = {};
    for (const node of graph.nodes) {
      if (graph.dependencyMap[node]) {
        dependencyMaps[node] = {
          inputs: graph.dependencyMap[node].inputs || [],
          calculationId: graph.dependencyMap[node].calculationId,
        };
      }
    }

    // Find the existing document
    const existingDoc = await topoOrderCollection.findOne({ graphId });

    // Update fields
    const updateDoc = {
      sortedAttributes,
      nodeCount: graph.nodes.size,
      edgesHash,
      dependencies: dependencyMaps,
      lastUpdated: new Date(),
      needsRecalculation: false,
    };

    // Add changed attributes information
    if (changedAttributes && changedAttributes.length > 0) {
      updateDoc.changedAttributes = changedAttributes;
      updateDoc.lastChangedAt = new Date();
    }

    if (existingDoc) {
      // Update existing document
      await topoOrderCollection.updateOne({ graphId }, { $set: updateDoc });
    } else {
      // Create new document if none exists
      await topoOrderCollection.insertOne({
        graphId,
        ...updateDoc,
        createdAt: new Date(),
      });
    }

    return graphId;
  } catch (err) {
    console.error("Error storing topological order:", err);
    throw err;
  }
}

/**
 * Retrieve the stored topological ordering if available with optimized lookup
 */
async function getStoredTopologicalOrder(graph) {
  try {
    const db = await connectToMongoDB();
    const topoOrderCollection = db.collection(process.env.CALCULATION_CACHE);

    // Create the same identifier used in storeTopologicalOrder
    const graphId = generateGraphId(graph.nodes);

    // Get the current edges hash
    const currentEdgesHash = generateGraphHash(graph);

    // Try to find the stored topological order
    const storedOrder = await topoOrderCollection.findOne({
      graphId,
      edgesHash: currentEdgesHash, // Only use if the graph structure hasn't changed
      needsRecalculation: { $ne: true }, // Skip if marked for recalculation
    });

    return storedOrder ? storedOrder.sortedAttributes : null;
  } catch (err) {
    console.error("Error retrieving topological order:", err);
    return null;
  }
}

/**
 * Invalidate specific topological orders that depend on given attributes
 * Also records which attributes triggered the invalidation
 */
async function invalidateTopologicalOrders(attributes) {
  try {
    const db = await connectToMongoDB();
    const topoOrderCollection = db.collection(process.env.CALCULATION_CACHE);

    if (!Array.isArray(attributes) || attributes.length === 0) {
      return 0;
    }

    // Find topological orders that contain any of the affected attributes
    const result = await topoOrderCollection.updateMany(
      {
        sortedAttributes: { $in: attributes },
      },
      {
        $set: {
          needsRecalculation: true,
          invalidatedAt: new Date(),
          invalidatedBy: attributes,
        },
      }
    );

    return result.modifiedCount;
  } catch (err) {
    console.error("Error invalidating topological orders:", err);
    return 0;
  }
}

/**
 * Optimized version of performOperations that doesn't trigger redundant calculations
 */

function getFrequencyWeight(frequency) {
  if (frequency === "M") return 3;
  if (frequency === "D") return 2;
  if (frequency.endsWith("H")) return 1; // All H variants have the same base weight
  return 0; // Default for unknown frequencies
}

function compareFrequencies(freq1, freq2) {
  const weight1 = getFrequencyWeight(freq1);
  const weight2 = getFrequencyWeight(freq2);

  if (weight1 === weight2) return "equal";
  if (weight1 > weight2) return "greater";
  return "lesser";
}


// converting into milliseconds
const MS_CONSTANTS = {
  MINUTE: 60 * 1000,
  HOUR: 60 * 60 * 1000,
  DAY: 24 * 60 * 60 * 1000,
};

// Parse frequency string to milliseconds and unit info
function parseFrequencyToMs(frequency) {
  const freqStr = String(frequency).trim();
  const simpleFormats = {
    M: { unit: "month", value: 1, ms: null },
    D: { unit: "day", value: 1, ms: MS_CONSTANTS.DAY },
    H: { unit: "hour", value: 1, ms: MS_CONSTANTS.HOUR },
    Min: { unit: "minute", value: 1, ms: MS_CONSTANTS.MINUTE },
  };

  if (simpleFormats[freqStr]) return simpleFormats[freqStr];

  const match = freqStr.match(/^(\d+)(H|Min|D|M)$/i);
  if (match) {
    const value = parseInt(match[1], 10);
    const unit = match[2].toLowerCase();
    const unitMap = {
      h: { unit: "hour", ms: MS_CONSTANTS.HOUR * value },
      min: { unit: "minute", ms: MS_CONSTANTS.MINUTE * value },
      d: { unit: "day", ms: MS_CONSTANTS.DAY * value },
      m: { unit: "month", ms: null },
    };
    if (unitMap[unit]) return { ...unitMap[unit], value };
  }

  return { unit: "hour", value: 1, ms: MS_CONSTANTS.HOUR };
}

// Add time interval to a date
function addTimeInterval(date, frequencyInfo) {
  const newDate = new Date(date);
  if (frequencyInfo.unit === "month") {
    newDate.setUTCMonth(newDate.getUTCMonth() + frequencyInfo.value);
  } else {
    newDate.setTime(newDate.getTime() + frequencyInfo.ms);
  }
  return newDate;
}

// Get end date based on value frequency
function getEndDate(startDate, valueFreqInfo) {
  const endDate = new Date(startDate);
  if (valueFreqInfo.unit === "month") {
    endDate.setUTCMonth(endDate.getUTCMonth() + valueFreqInfo.value, 0);
    endDate.setUTCHours(23, 59, 59, 999);
  } else if (valueFreqInfo.unit === "day") {
    endDate.setUTCDate(endDate.getUTCDate() + valueFreqInfo.value - 1);
    endDate.setUTCHours(23, 59, 59, 999);
  } else {
    endDate.setTime(endDate.getTime() + valueFreqInfo.ms - 1);
  }
  return endDate;
}

// Dynamically normalize start date based on outputFreq and valueFreq
function normalizeStartDateDynamic(date, outputFreqInfo, valueFreqInfo) {
  const normalized = new Date(date);
  if (outputFreqInfo.unit === "month" || outputFreqInfo.unit === "day") {
    // Always start from beginning of month
    normalized.setUTCDate(1);
    normalized.setUTCHours(0, 0, 0, 0);
  } else if (outputFreqInfo.unit === "hour") {
    if (valueFreqInfo.unit === "month") {
      normalized.setUTCDate(1);
      normalized.setUTCHours(0, 0, 0, 0);
    } else if (valueFreqInfo.unit === "day") {
      // Start from 00:00 of day + outputFreq value (hours)
      normalized.setUTCHours(0, 0, 0, 0);
      // normalized.setTime(normalized.getTime() + (outputFreqInfo.value * MS_CONSTANTS.HOUR));
    } else {
      normalized.setUTCHours(0, 0, 0, 0);
    }
  } else if (outputFreqInfo.unit === "minute") {
    normalized.setUTCHours(0, 0, 0, 0);
  } else {
    normalized.setUTCHours(0, 0, 0, 0); // Fallback
  }
  return normalized;
}

// Generate frequency range dynamically
function generateFrequencyRange(outputFreq, valueFreq, startOfTriggeredDate) {
  const range = [];
  let currentDate = new Date(startOfTriggeredDate);
  if (isNaN(currentDate.getTime())) {
    console.error("Invalid date:", startOfTriggeredDate);
    return [];
  }

  try {
    const outputFreqInfo = parseFrequencyToMs(outputFreq);
    const valueFreqInfo = parseFrequencyToMs(valueFreq);
    currentDate = normalizeStartDateDynamic(
      currentDate,
      outputFreqInfo,
      valueFreqInfo
    );
    const endDate = getEndDate(new Date(startOfTriggeredDate), valueFreqInfo);

    let iterationDate = new Date(currentDate);
    let counter = 0,
      maxIterations = 100000;

    while (iterationDate <= endDate && counter < maxIterations) {
      range.push(new Date(iterationDate));
      iterationDate = addTimeInterval(iterationDate, outputFreqInfo);
      counter++;
    }
  } catch (err) {
    console.error("Error generating range:", err.message);
    return [];
  }

  return range;
}

// Format date range nicely
function formatDateRange(dateRange, frequency) {
  if (!dateRange || dateRange.length === 0) {
    return { start: null, end: null, values: [] };
  }

  const start = dateRange[0];
  const end = dateRange[dateRange.length - 1];
  const frequencyInfo = parseFrequencyToMs(frequency);
  const baseUnit = frequencyInfo.unit;

  const formatTemplates = {
    month: (d) =>
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(
        2,
        "0"
      )}-${String(d.getUTCDate()).padStart(2, "0")}`,
    day: (d) =>
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(
        2,
        "0"
      )}-${String(d.getUTCDate()).padStart(2, "0")}`,
    hour: (d) =>
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(
        2,
        "0"
      )}-${String(d.getUTCDate()).padStart(2, "0")} ${String(
        d.getUTCHours()
      ).padStart(2, "0")}:00`,
    minute: (d) =>
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(
        2,
        "0"
      )}-${String(d.getUTCDate()).padStart(2, "0")} ${String(
        d.getUTCHours()
      ).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`,
  };

  const formatter = formatTemplates[baseUnit] || formatTemplates.hour;
  const formattedValues = dateRange.map(formatter);

  return {
    start,
    end,
    formattedStart: formattedValues[0],
    formattedEnd: formattedValues[formattedValues.length - 1],
    values: formattedValues,
    count: formattedValues.length,
    frequency,
    baseUnit,
  };
}

// Main function
function processLessComparison(outputFreq, valueFreq, startOfTriggeredDate) {
  console.log(
    `Generating range for ${outputFreq} within ${valueFreq} starting from ${startOfTriggeredDate}`
  );
  const dateRange = generateFrequencyRange(
    outputFreq,
    valueFreq,
    startOfTriggeredDate
  );
  const formattedRange = formatDateRange(dateRange, outputFreq);
  console.log(`Generated ${formattedRange.count} intervals`);
  console.log(`Start: ${formattedRange.formattedStart}`);
  console.log(`End: ${formattedRange.formattedEnd}`);
  return formattedRange;
}

async function multiFreqhandling(
  group,
  attributeMap,
  registerMap,
  impactedAttrs,
  startOfTriggeredDate
) {
  try {
    const infix = [];
    const rawTokens = [];
    let finalExpression = [];
    for (let i = 0; i < group.length; i++) {
      const {
        calculationId,
        attribute,
        operator,
        register,
        constValue,
        offset,
      } = group[i];
      const next = group[i + 1];

      if (register && !attribute && operator !== "S") {
        const regVal = registerMap.get(register);

        console.log("regval", regVal);

        if (regVal !== undefined) {
          infix.push(operator, regVal);
          rawTokens.push(operator);
        } else {
          throw new Error(
            `Register value not found for ${calculationId}-${register}`
          );
        }
      }

      if (!attribute && constValue !== undefined && constValue !== null) {
        infix.push(",", constValue);
      } else if (!attribute) continue;
      const attrValue = attributeMap.get(attribute);

      if (typeof attrValue !== "number") {
        continue;
      }

      if (i === 0) {
        infix.push(attribute);
      } else if (operator === "S") {
        const expression = infix.join("");
        // finalExpression = `${attribute} = ${expression}`;
        finalExpression.push({
          outputAttribute: attribute,
          expression: expression,
        });
        infix.length = 0;
      } else {
        infix.push(",", attribute);
      }
    }

    const result = {};

    // Process each item in finalExpression
    finalExpression.forEach((item) => {
      const { outputAttribute, expression } = item;

      // Extract the frequency from outputAttribute (part after the underscore)
      const outputFrequency = outputAttribute.split("_").pop();

      // If this frequency doesn't exist in result yet, initialize it
      if (!result[outputFrequency]) {
        result[outputFrequency] = [];
      }

      // Split the expression by comma
      const expressionParts = expression.split(",");

      // Check each part against impactedAttrs
      expressionParts.forEach((part) => {
        if (impactedAttrs.has(part)) {
          // If there's a match, extract its frequency
          const matchedFrequency = part.split("_").pop();

          // Add to result if not already present
          if (!result[outputFrequency].includes(matchedFrequency)) {
            result[outputFrequency].push(matchedFrequency);
          }
        }
      });
    });
    // console.log(result);

    const comparisonResults = {};
    const groupsToReturn = [];

    // Iterate through each key in the result object
    for (const outputFreq in result) {
      comparisonResults[outputFreq] = [];

      // Process each value in the array
      result[outputFreq].forEach((valueFreq) => {
        const comparison = compareFrequencies(outputFreq, valueFreq);
        comparisonResults[outputFreq].push({
          value: valueFreq,
          comparison: comparison,
        });
        if (comparison === "equal" || comparison === "greater") {
          groupsToReturn.push({ group, startOfTriggeredDate });
        }

        // else if (comparison === "lesser") {
        else {
          // const range = processLessComparison("2H", "D", startOfTriggeredDate);
          const range = processLessComparison(
            outputFreq,
            valueFreq,
            startOfTriggeredDate
          );
          for (let varCount = 0; varCount < range.values.length; varCount++) {
            // const newStartOfTriggeredDate = new Date(range.values[varCount]);

            // console.log("date", newStartOfTriggeredDate);

            // const newTriggeredDate = new Date(
            //   Date.UTC(
            //     newStartOfTriggeredDate.getUTCFullYear(),
            //     newStartOfTriggeredDate.getUTCMonth(),
            //     newStartOfTriggeredDate.getUTCDate(),
            //     newStartOfTriggeredDate.getUTCHours(),
            //     newStartOfTriggeredDate.getUTCMinutes(),
            //     newStartOfTriggeredDate.getUTCSeconds(),
            //     newStartOfTriggeredDate.getUTCMilliseconds()
            //   )
            // );

            const dateStr = range.values[varCount]; // e.g. "2025-05-13 07:00"

            // If your string is in "YYYY-MM-DD HH:mm", split it
            const [datePart, timePart] = dateStr.split(" ");
            const [year, month, day] = datePart.split("-").map(Number);
            const [hour, minute] = timePart.split(":").map(Number);

            // Construct Date in UTC
            const newTriggeredDate = new Date(
              Date.UTC(year, month - 1, day, hour, minute)
            );

            groupsToReturn.push({ group, newTriggeredDate });
          }
        }
      });
    }

    return groupsToReturn;
  } catch (err) {
    console.error("Error invalidating topological orders:", err);
    return 0;
  }
}

async function performOperationsOptimized(
  groups,
  processedAttributes = new Set(),
  graph = null,
  triggeredCalcDate,
  impactedAttrs
) {
  const db = await connectToMongoDB();

  const attributeCollection = db.collection(
    process.env.ATTRIBUTE_VALUE_COLLECTION
  );
  const stepCollection = db.collection(
    process.env.CALCULATION_STEPS_COLLECTION
  );

  const results = [];
  const offsetAttr = new Map();
  const freqAttr = new Map();
  const stepQueries = [];

  let attributes1 = []; // Declare attributes1 here to ensure it's defined

  // Convert to UTC date to ensure global standardization
  const triggeredDate = new Date(triggeredCalcDate);

  // Create start of day in UTC
  let startOfTriggeredDate = new Date(
    Date.UTC(
      triggeredDate.getUTCFullYear(),
      triggeredDate.getUTCMonth(),
      triggeredDate.getUTCDate(),
      triggeredDate.getUTCHours(),
      triggeredDate.getUTCMinutes(),
      triggeredDate.getUTCSeconds(),
      triggeredDate.getUTCMilliseconds()
    )
  );

  // First, gather all attributes and registers
  for (const group of groups) {
    for (const step of group) {
      if (step.attribute) {
        const stepAttributeFreq = step.attribute;
        const stepOffset = step.offset || 0;
        offsetAttr.set(stepAttributeFreq, stepOffset);
        freqAttr.set(stepAttributeFreq, stepAttributeFreq);

        // Create offset dates using UTC to ensure global standardization
        const offsetStartTriggeredDate = new Date(startOfTriggeredDate);
        offsetStartTriggeredDate.setUTCDate(
          offsetStartTriggeredDate.getUTCDate() + stepOffset
        );

        const offsetStartTriggeredMonth = new Date(startOfTriggeredDate);
        offsetStartTriggeredMonth.setUTCMonth(
          offsetStartTriggeredMonth.getUTCMonth() + stepOffset
        );

        const offsetStartTriggeredHours = new Date(startOfTriggeredDate);
        offsetStartTriggeredHours.setUTCHours(
          offsetStartTriggeredHours.getUTCHours() + stepOffset
        );
        const attributeQueryResult = await attributeCollection
          .find({
            attributeId: stepAttributeFreq,
            $expr: {
              $switch: {
                branches: [
                  // Daily frequency match: only compare date (YYYY-MM-DD)
                  {
                    case: { $eq: ["$frequency", "D"] },
                    then: {
                      $eq: [
                        {
                          $dateToString: {
                            format: "%Y-%m-%d",
                            date: { $toDate: "$createdOn" },
                            timezone: "UTC",
                          },
                        },
                        {
                          $dateToString: {
                            format: "%Y-%m-%d",
                            date: offsetStartTriggeredDate,
                            timezone: "UTC",
                          },
                        },
                      ],
                    },
                  },
                  // Monthly frequency match: match both month and year
                  {
                    case: { $eq: ["$frequency", "M"] },
                    then: {
                      $and: [
                        {
                          $eq: [
                            {
                              $month: {
                                $dateFromString: {
                                  dateString: "$createdOn",
                                  timezone: "UTC",
                                },
                              },
                            },
                            { $month: { $toDate: offsetStartTriggeredMonth } },
                          ],
                        },
                        {
                          $eq: [
                            {
                              $year: {
                                $dateFromString: {
                                  dateString: "$createdOn",
                                  timezone: "UTC",
                                },
                              },
                            },
                            { $year: { $toDate: offsetStartTriggeredMonth } },
                          ],
                        },
                      ],
                    },
                  },
                  // Hour-based frequency match (handles H, 1H, 2H, 3H, etc.)
                  {
                    case: {
                      $regexMatch: { input: "$frequency", regex: /^\d*H$/ },
                    },
                    then: {
                      $and: [
                        // First ensure we're on the same day
                        {
                          $eq: [
                            {
                              $dateToString: {
                                format: "%Y-%m-%d",
                                date: { $toDate: "$createdOn" },
                                timezone: "UTC",
                              },
                            },
                            {
                              $dateToString: {
                                format: "%Y-%m-%d",
                                date: offsetStartTriggeredHours,
                                timezone: "UTC",
                              },
                            },
                          ],
                        },
                        // Then compare hour counters
                        {
                          $eq: [
                            "$counter",
                            {
                              $let: {
                                vars: {
                                  hourFreqNumber: {
                                    $convert: {
                                      input: {
                                        $replaceAll: {
                                          input: "$frequency",
                                          find: "H",
                                          replacement: "",
                                        },
                                      },
                                      to: "int",
                                      onError: 1,
                                      onNull: 1,
                                    },
                                  },
                                  hour: { $hour: { $toDate: "$createdOn" } },
                                },
                                in: {
                                  $floor: {
                                    $divide: ["$$hour", "$$hourFreqNumber"],
                                  },
                                },
                              },
                            },
                          ],
                        },
                      ],
                    },
                  },
                  // Weekly frequency match: match same week (year + ISO week number)
                  {
                    case: { $eq: ["$frequency", "W"] },
                    then: {
                      $and: [
                        {
                          $eq: [
                            {
                              $year: {
                                $dateFromString: {
                                  dateString: "$createdOn",
                                  timezone: "UTC",
                                },
                              },
                            },
                            { $year: { $toDate: offsetStartTriggeredDate } },
                          ],
                        },
                        {
                          $eq: [
                            {
                              $week: {
                                $dateFromString: {
                                  dateString: "$createdOn",
                                  timezone: "UTC",
                                },
                              },
                            },
                            { $week: { $toDate: offsetStartTriggeredDate } },
                          ],
                        },
                      ],
                    },
                  },
                  // Quarterly frequency match: match same quarter
                  {
                    case: { $eq: ["$frequency", "Q"] },
                    then: {
                      $and: [
                        {
                          $eq: [
                            {
                              $year: {
                                $dateFromString: {
                                  dateString: "$createdOn",
                                  timezone: "UTC",
                                },
                              },
                            },
                            { $year: { $toDate: offsetStartTriggeredMonth } },
                          ],
                        },
                        {
                          $eq: [
                            {
                              $ceil: {
                                $divide: [
                                  {
                                    $month: {
                                      $dateFromString: {
                                        dateString: "$createdOn",
                                        timezone: "UTC",
                                      },
                                    },
                                  },
                                  3,
                                ],
                              },
                            },
                            {
                              $ceil: {
                                $divide: [
                                  { $month: { $toDate: offsetStartTriggeredMonth } },
                                  3,
                                ],
                              },
                            },
                          ],
                        },
                      ],
                    },
                  },
                  // Semi-Annual frequency match: match same half-year
                  {
                    case: { $eq: ["$frequency", "S"] },
                    then: {
                      $and: [
                        {
                          $eq: [
                            {
                              $year: {
                                $dateFromString: {
                                  dateString: "$createdOn",
                                  timezone: "UTC",
                                },
                              },
                            },
                            { $year: { $toDate: offsetStartTriggeredMonth } },
                          ],
                        },
                        {
                          $eq: [
                            {
                              $cond: {
                                if: { $lte: [{ $month: { $dateFromString: { dateString: "$createdOn", timezone: "UTC" } } }, 6] },
                                then: 1,
                                else: 2,
                              },
                            },
                            {
                              $cond: {
                                if: { $lte: [{ $month: { $toDate: offsetStartTriggeredMonth } }, 6] },
                                then: 1,
                                else: 2,
                              },
                            },
                          ],
                        },
                      ],
                    },
                  },
                  // Yearly frequency match: match same year
                  {
                    case: { $eq: ["$frequency", "Y"] },
                    then: {
                      $eq: [
                        {
                          $year: {
                            $dateFromString: {
                              dateString: "$createdOn",
                              timezone: "UTC",
                            },
                          },
                        },
                        { $year: { $toDate: offsetStartTriggeredMonth } },
                      ],
                    },
                  },
                ],
                default: false,
              },
            },
          })
          .toArray();

        // Append to attributes1 array instead of destructuring
        attributes1 = attributes1.concat(attributeQueryResult);
      }

      if (step.register && !step.attribute && step.operator !== "S") {
        stepQueries.push({
          calculationId: step.calculationId,
          register: step.register,
        });
      }
    }
  }

  const registerSteps =
    stepQueries.length > 0
      ? await stepCollection.find({ $or: stepQueries }).toArray()
      : [];

  const attributeMap = new Map(
    attributes1.map((attr) => [attr.attributeId, attr.value])
  );

  const registerMap = new Map(
    registerSteps
      .filter((r) => r.value !== undefined)
      .map((r) => [r.register, r.value])
  );

  const attributeUpdates = [];
  const stepUpdates = [];
  const outputAttributeIds = [];

  // Process immediate calculations first
  for (let group of groups) {
    const infix = [];
    const rawTokens = [];
    let lastAttributeId = null;

    const updatedGroups = await multiFreqhandling(
      group,
      attributeMap,
      registerMap,
      impactedAttrs,
      startOfTriggeredDate
    );

    // console.log("up", updatedGroups);

    // const triggerGroup = updatedGroups[0];

    for (let upGrp = 0; upGrp < updatedGroups.length; upGrp++) {
      group = updatedGroups[upGrp].group;

      startOfTriggeredDate = updatedGroups[upGrp].startOfTriggeredDate;

      for (let i = 0; i < group.length; i++) {
        const {
          calculationId,
          attribute,
          operator,
          register,
          constValue,
          offset,
        } = group[i];
        const next = group[i + 1];

        const offsetStartTriggeredDate = new Date(startOfTriggeredDate);
        offsetStartTriggeredDate.setUTCDate(
          offsetStartTriggeredDate.getUTCDate() + offset
        );

        const offsetStartTriggeredMonth = new Date(startOfTriggeredDate);
        offsetStartTriggeredMonth.setUTCMonth(
          offsetStartTriggeredMonth.getUTCMonth() + offset
        );

        const offsetStartTriggeredHours = new Date(startOfTriggeredDate);
        offsetStartTriggeredHours.setUTCHours(
          offsetStartTriggeredHours.getUTCHours() + offset
        );

        if (register && !attribute && operator !== "S") {
          const regVal = registerMap.get(register);
          if (regVal !== undefined) {
            infix.push(operator, regVal);
            rawTokens.push(operator);
          } else {
            throw new Error(
              `Register value not found for ${calculationId}-${register}`
            );
          }
        }

        if (!attribute && constValue !== undefined && constValue !== null) {
          infix.push(operator, constValue);
          rawTokens.push(operator, constValue);
        } else if (!attribute) continue;

        const attrValue = attributeMap.get(attribute);

        if (typeof attrValue !== "number") {
          continue;
        }

        lastAttributeId = attribute;

        if (i === 0) {
          infix.push(attrValue);
          rawTokens.push(attribute);
        } else if (operator === "S") {
          const expression = infix.join(" ");
          const evaluated = math.evaluate(expression);

          attributeMap.set(lastAttributeId, evaluated);

          attributeUpdates.push({
            updateOne: {
              filter: {
                attributeId: lastAttributeId,
                // frequency: lastAttributeFreq,
                $expr: {
                  $switch: {
                    branches: [
                      // Daily frequency match: only compare date (YYYY-MM-DD)
                      {
                        case: { $eq: ["$frequency", "D"] },
                        then: {
                          $eq: [
                            {
                              $dateToString: {
                                format: "%Y-%m-%d",
                                date: { $toDate: "$createdOn" },
                                timezone: "UTC",
                              },
                            },
                            {
                              $dateToString: {
                                format: "%Y-%m-%d",
                                date: offsetStartTriggeredDate,
                                timezone: "UTC",
                              },
                            },
                          ],
                        },
                      },
                      // Monthly frequency match: match both month and year
                      {
                        case: { $eq: ["$frequency", "M"] },
                        then: {
                          $and: [
                            {
                              $eq: [
                                {
                                  $month: {
                                    $dateFromString: {
                                      dateString: "$createdOn",
                                      timezone: "UTC",
                                    },
                                  },
                                },
                                {
                                  $month: {
                                    $toDate: offsetStartTriggeredMonth,
                                  },
                                },
                              ],
                            },
                            {
                              $eq: [
                                {
                                  $year: {
                                    $dateFromString: {
                                      dateString: "$createdOn",
                                      timezone: "UTC",
                                    },
                                  },
                                },
                                {
                                  $year: { $toDate: offsetStartTriggeredMonth },
                                },
                              ],
                            },
                          ],
                        },
                      },
                      // Hour-based frequency match (handles H, 1H, 2H, 3H, etc.)
                      {
                        case: {
                          $regexMatch: { input: "$frequency", regex: /^\d*H$/ },
                        },
                        then: {
                          $and: [
                            // First ensure we're on the same day
                            {
                              $eq: [
                                {
                                  $dateToString: {
                                    format: "%Y-%m-%d",
                                    date: { $toDate: "$createdOn" },
                                    timezone: "UTC",
                                  },
                                },
                                {
                                  $dateToString: {
                                    format: "%Y-%m-%d",
                                    date: offsetStartTriggeredHours,
                                    timezone: "UTC",
                                  },
                                },
                              ],
                            },
                            // Then compare hour counters
                            {
                              $eq: [
                                "$counter",
                                {
                                  $let: {
                                    vars: {
                                      hourFreqNumber: {
                                        $convert: {
                                          input: {
                                            $replaceAll: {
                                              input: "$frequency",
                                              find: "H",
                                              replacement: "",
                                            },
                                          },
                                          to: "int",
                                          onError: 1,
                                          onNull: 1,
                                        },
                                      },
                                      hour: {
                                        $hour: { $toDate: "$createdOn" },
                                      },
                                    },
                                    in: {
                                      $floor: {
                                        $divide: ["$$hour", "$$hourFreqNumber"],
                                      },
                                    },
                                  },
                                },
                              ],
                            },
                          ],
                        },
                      },
                    ],
                    default: false,
                  },
                },
              },
              update: { $set: { value: evaluated } },
              // upsert: true
            },
          });

          if (next?.operator === "S" && next.register) {
            stepUpdates.push({
              updateOne: {
                filter: { _id: next._id },
                update: { $set: { value: evaluated } },
              },
            });
          }

          results.push({
            attributeId: lastAttributeId,
            expression: `${lastAttributeId} = ${expression}`,
            result: evaluated,
          });

          outputAttributeIds.push(lastAttributeId);

          // Mark attribute as processed
          processedAttributes.add(lastAttributeId);

          infix.length = 0;
          rawTokens.length = 0;
        } else {
          infix.push(operator, attrValue);
          rawTokens.push(operator, attribute);
        }
      }
    }
    const finalAttrbuteFreq =
      attributeUpdates[0].updateOne.filter.attributeId;
    const finalStepCollection = await stepCollection.findOne({
      attribute: finalAttrbuteFreq,
    });

    if (
      (finalStepCollection && finalStepCollection.calcReTrigInd === true) ||
      finalStepCollection.calcTrigInd === true
    ) {
      const test = await attributeCollection.bulkWrite(attributeUpdates);
      // console.log(test);
    }

    // else if (
    //   finalStepCollection &&
    //   finalStepCollection.calcTrigInd === true
    // ) {
    //   // Convert your updates to use upsert
    //   // const upsertUpdates = attributeUpdates.map((update) => {
    //   //   if (update.updateOne) {
    //   //     return {
    //   //       updateOne: {
    //   //         filter: update.updateOne.filter,
    //   //         update: update.updateOne.update,
    //   //         upsert: true, // Enable upsert
    //   //       },
    //   //     };
    //   //   }
    //   // });

    //   // if (upsertUpdates.length > 0) {
    //   //   const test = await attributeCollection.bulkWrite(upsertUpdates);
    //   //   console.log(test);
    //   // }

    //   const upsertUpdates = [];

    //   for (const update of attributeUpdates) {
    //     const { filter, update: updateData } = update.updateOne;

    //     // Check if filter contains $expr
    //     if (filter.$expr) {
    //       // Manually split out the filter (without $expr)
    //       const baseFilter = { attributeFreq: filter.attributeFreq }; // Add other base fields if needed
    //       const exprQuery = { $expr: filter.$expr };

    //       // Find a matching document using the base filter + $expr
    //       const existingDoc = await attributeCollection.findOne({
    //         ...baseFilter,
    //         ...exprQuery,
    //       });

    //       if (existingDoc) {
    //         // Match found, perform an updateOne on the matched _id
    //         upsertUpdates.push({
    //           updateOne: {
    //             filter: { _id: existingDoc._id },
    //             update: updateData,
    //           },
    //         });
    //       } else {
    //         // No match found, prepare insertOne
    //         // Construct the new document based on your update content
    //         console.log(filter);

    //         const insertDoc = {
    //           attributeFreq: filter.attributeFreq,
    //           frequency: extractFrequency(updateData), // Extract frequency if possible
    //           createdOn: new Date(), // Use your offsetStartTriggered date if needed
    //           counter: extractCounter(updateData), // Extract counter if needed
    //           value: updateData.$set.value,
    //         };
    //         upsertUpdates.push({
    //           insertOne: { document: insertDoc },
    //         });
    //       }
    //     } else {
    //       // No $expr in filter, can use upsert directly
    //       upsertUpdates.push({
    //         updateOne: {
    //           filter,
    //           update: updateData,
    //           upsert: true,
    //         },
    //       });
    //     }
    //   }

    //   // Finally, execute the bulkWrite
    //   if (upsertUpdates.length > 0) {
    //     // const result = await attributeCollection.bulkWrite(upsertUpdates);
    //     // console.log(result);
    //   }

    //   // Optional: Helper functions to extract fields
    //   function extractFrequency(updateData) {
    //     // You may need to pass in frequency from your context, or extract from updateData
    //     return updateData.$set.frequency || "D"; // Default to 'D', adjust as needed
    //   }

    //   function extractCounter(updateData) {
    //     return updateData.$set.counter || 0; // Default to 0, adjust as needed
    //   }
    // }
  }

  if (stepUpdates.length) {
    await stepCollection.bulkWrite(stepUpdates);
  }

  return results;
}

async function newPerformOperations(
  calcMapping,
  triggeredCalcDate,
  impactedAttrs
) {
  try {
    const db = await connectToMongoDB();
    const attributeCollectionName = db.collection(
      process.env.ATTRIBUTE_VALUE_COLLECTION
    );
    const inputAttributeList = calcMapping.inputAttributeList;
    const changedOutputAttributes = new Set(); // Track output attributes that changed
    
    // Extract date from triggeredCalcDate once for reuse throughout the function
    const triggeredDateObj = new Date(triggeredCalcDate);
    const triggeredDateStr = triggeredDateObj.toISOString();
    
    // Fetch Function Model (template) to get jsLogic if not in mapping
    let jsLogic = calcMapping.jsLogic;
    if (!jsLogic && calcMapping.templateId) {
      const template = await db
        .collection(process.env.FUNCTION_MODEL_COLLECTION)
        .findOne({ calculationId: calcMapping.templateId });
      if (template && template.jsLogic) {
        jsLogic = template.jsLogic;
        // Update calcMapping with jsLogic for use below
        calcMapping.jsLogic = jsLogic;
      }
    }

    const matchedFrequencies = new Set();

    const results = [];

    // Check each key in inputAttributeList against impactedAttr
    for (const inputKey of Object.keys(inputAttributeList)) {
      // Check if this input key matches any impacted attribute
      // inputKey format: "typeName#attributeName#frequency#date"
      // impactedAttrs contains full identifiers in same format
      let isImpacted = impactedAttrs.has(inputKey);
      
      // Also check base pattern (without date) for flexible matching
      if (!isImpacted && inputKey.includes('#')) {
        const parts = inputKey.split('#');
        if (parts.length >= 3) {
          const basePattern = `${parts[0]}#${parts[1]}#${parts[2]}`;
          // Check if any impacted attr starts with this base pattern
          for (const impactedAttr of impactedAttrs) {
            if (impactedAttr.startsWith(basePattern + '#')) {
              isImpacted = true;
              break;
            }
          }
        }
      }
      
      if (isImpacted) {
        // Extract frequency from new format: "typeName#attributeName#frequency#date"
        if (inputKey.includes('#')) {
          const parts = inputKey.split('#');
          if (parts.length >= 3) {
            matchedFrequencies.add(parts[2]); // frequency is the 3rd part
          }
        } else {
          // Fallback for old format: "attributeId_frequency"
          const parts = inputKey.split("_");
          if (parts.length > 1) {
            matchedFrequencies.add(parts[1]);
          }
        }
      }
    }

    // Get output attribute frequencies
    const outputFrequencies = new Set();
    for (const output of Object.values(calcMapping.outputJsonSchema)) {
      if (output.frequency) {
        outputFrequencies.add(output.frequency);
      }
    }

    // Create the result object mapping output frequencies to matched frequencies
    const result = {};
    for (const outputFreq of outputFrequencies) {
      result[outputFreq] = [...matchedFrequencies];
    }

    // console.log(result);
    const triggeredDate = new Date(triggeredCalcDate);

    let startOfTriggeredDate = new Date(
      Date.UTC(
        triggeredDate.getUTCFullYear(),
        triggeredDate.getUTCMonth(),
        triggeredDate.getUTCDate(),
        triggeredDate.getUTCHours(),
        triggeredDate.getUTCMinutes(),
        triggeredDate.getUTCSeconds(),
        triggeredDate.getUTCMilliseconds()
      )
    );
    const comparisonResults = {};
    const groupsToReturn = [];

    // Iterate through each key in the result object
    for (const outputFreq in result) {
      comparisonResults[outputFreq] = [];

      // Process each value in the array
      result[outputFreq].forEach((valueFreq) => {
        const comparison = compareFrequencies(outputFreq, valueFreq);
        // console.log(outputFreq, valueFreq);

        comparisonResults[outputFreq].push({
          value: valueFreq,
          comparison: comparison,
        });
        if (comparison === "equal" || comparison === "greater") {
          groupsToReturn.push({ calcMapping, startOfTriggeredDate });
        }

        // else if (comparison === "lesser") {
        else {
          // const range = processLessComparison("2H", "D", startOfTriggeredDate);

          const range = processLessComparison(
            outputFreq,
            valueFreq,
            startOfTriggeredDate
          );
          for (let varCount = 0; varCount < range.values.length; varCount++) {
            const newStartOfTriggeredDate = new Date(range.values[varCount]);

            const newTriggeredDate = new Date(
              Date.UTC(
                newStartOfTriggeredDate.getUTCFullYear(),
                newStartOfTriggeredDate.getUTCMonth(),
                newStartOfTriggeredDate.getUTCDate(),
                newStartOfTriggeredDate.getUTCHours(),
                newStartOfTriggeredDate.getUTCMinutes(),
                newStartOfTriggeredDate.getUTCSeconds(),
                newStartOfTriggeredDate.getUTCMilliseconds()
              )
            );

            startOfTriggeredDate = newStartOfTriggeredDate;

            groupsToReturn.push({ calcMapping, startOfTriggeredDate });
          }
        }
      });
    }

    for (let upGrp = 0; upGrp < groupsToReturn.length; upGrp++) {
      const inputAttrMap = groupsToReturn[upGrp].calcMapping.inputJsonSchema;
      const output = {};
      const offsetAttr = {};
      // Use triggered date for consistency (already extracted at function level)
      
      for (const key in inputAttrMap) {
        let { typeName, attributeName, frequency, offset, attribute } = inputAttrMap[key];
        // New format: typeName#attributeName#frequency#date (use triggered date)
        const attributeId = typeName && attributeName 
          ? `${typeName.name}#${attributeName}#${frequency}#${triggeredDateStr}`
          : `${attribute}_${frequency}`; // Fallback for old format
        output[key] = { attribute: attributeId };
        offsetAttr[attributeId] = offset;
      }

      const inputKeys = Object.keys(inputAttrMap);
      const attributeIds = inputKeys.map((key) => output[key].attribute);

      // const triggeredDate = new Date(triggeredCalcDate);
      // const startOfTriggeredDate = new Date(
      //   Date.UTC(
      //     triggeredDate.getUTCFullYear(),
      //     triggeredDate.getUTCMonth(),
      //     triggeredDate.getUTCDate(),
      //     triggeredDate.getUTCHours(),
      //     triggeredDate.getUTCMinutes(),
      //     triggeredDate.getUTCSeconds(),
      //     triggeredDate.getUTCMilliseconds()
      //   )
      // );

      const attributeQueries = [];

      startOfTriggeredDate = groupsToReturn[upGrp].startOfTriggeredDate;

      for (let attribute in attributeIds) {
        const attributeId = attributeIds[attribute];
        const attributeOffset = offsetAttr[attributeId];

        const offsetStartTriggeredDate = new Date(startOfTriggeredDate);
        offsetStartTriggeredDate.setUTCDate(
          offsetStartTriggeredDate.getUTCDate() + attributeOffset
        );

        const offsetStartTriggeredMonth = new Date(startOfTriggeredDate);
        offsetStartTriggeredMonth.setUTCMonth(
          offsetStartTriggeredMonth.getUTCMonth() + attributeOffset
        );

        const offsetStartTriggeredHours = new Date(startOfTriggeredDate);
        offsetStartTriggeredHours.setUTCHours(
          offsetStartTriggeredHours.getUTCHours() + attributeOffset
        );
        
        // First try simple exact match on attributeId (faster and more reliable)
        // Then fall back to date-based matching if needed
        const dateBasedFilter = {
          attributeId: attributeId,
          $expr: {
            $switch: {
              branches: [
                // Daily frequency match: only compare date (YYYY-MM-DD)
                {
                  case: { $eq: ["$frequency", "D"] },
                  then: {
                    $eq: [
                      {
                        $dateToString: {
                          format: "%Y-%m-%d",
                          date: { $toDate: "$createdOn" },
                          timezone: "UTC",
                        },
                      },
                      {
                        $dateToString: {
                          format: "%Y-%m-%d",
                          date: startOfTriggeredDate,
                          timezone: "UTC",
                        },
                      },
                    ],
                  },
                },
                // Monthly frequency match: match both month and year
                {
                  case: { $eq: ["$frequency", "M"] },
                  then: {
                    $and: [
                      {
                        $eq: [
                          {
                            $month: {
                              $dateFromString: {
                                dateString: "$createdOn",
                                timezone: "UTC",
                              },
                            },
                          },
                          { $month: { $toDate: startOfTriggeredDate } },
                        ],
                      },
                      {
                        $eq: [
                          {
                            $year: {
                              $dateFromString: {
                                dateString: "$createdOn",
                                timezone: "UTC",
                              },
                            },
                          },
                          { $year: { $toDate: startOfTriggeredDate } },
                        ],
                      },
                    ],
                  },
                },
                // Hour-based frequency match (handles H, 1H, 2H, 3H, etc.)
                {
                  case: {
                    $regexMatch: { input: "$frequency", regex: /^\d*H$/ },
                  },
                  then: {
                    $and: [
                      // First ensure we're on the same day
                      {
                        $eq: [
                          {
                            $dateToString: {
                              format: "%Y-%m-%d",
                              date: { $toDate: "$createdOn" },
                              timezone: "UTC",
                            },
                          },
                          {
                            $dateToString: {
                              format: "%Y-%m-%d",
                              date: startOfTriggeredDate,
                              timezone: "UTC",
                            },
                          },
                        ],
                      },
                      // Then compare hour counters
                      {
                        $eq: [
                          "$counter",
                          {
                            $let: {
                              vars: {
                                hourFreqNumber: {
                                  $convert: {
                                    input: {
                                      $replaceAll: {
                                        input: "$frequency",
                                        find: "H",
                                        replacement: "",
                                      },
                                    },
                                    to: "int",
                                    onError: 1,
                                    onNull: 1,
                                  },
                                },
                                hour: { $hour: { $toDate: "$createdOn" } },
                              },
                              in: {
                                $floor: {
                                  $divide: ["$$hour", "$$hourFreqNumber"],
                                },
                              },
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
                // Weekly frequency match: match same week (year + ISO week number)
                {
                  case: { $eq: ["$frequency", "W"] },
                  then: {
                    $and: [
                      {
                        $eq: [
                          {
                            $year: {
                              $dateFromString: {
                                dateString: "$createdOn",
                                timezone: "UTC",
                              },
                            },
                          },
                          { $year: { $toDate: startOfTriggeredDate } },
                        ],
                      },
                      {
                        $eq: [
                          {
                            $week: {
                              $dateFromString: {
                                dateString: "$createdOn",
                                timezone: "UTC",
                              },
                            },
                          },
                          { $week: { $toDate: startOfTriggeredDate } },
                        ],
                      },
                    ],
                  },
                },
                // Quarterly frequency match: match same quarter (year + quarter: Q1=1-3, Q2=4-6, Q3=7-9, Q4=10-12)
                {
                  case: { $eq: ["$frequency", "Q"] },
                  then: {
                    $and: [
                      {
                        $eq: [
                          {
                            $year: {
                              $dateFromString: {
                                dateString: "$createdOn",
                                timezone: "UTC",
                              },
                            },
                          },
                          { $year: { $toDate: startOfTriggeredDate } },
                        ],
                      },
                      {
                        $eq: [
                          {
                            $ceil: {
                              $divide: [
                                {
                                  $month: {
                                    $dateFromString: {
                                      dateString: "$createdOn",
                                      timezone: "UTC",
                                    },
                                  },
                                },
                                3,
                              ],
                            },
                          },
                          {
                            $ceil: {
                              $divide: [
                                { $month: { $toDate: startOfTriggeredDate } },
                                3,
                              ],
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
                // Semi-Annual frequency match: match same half-year (year + half: H1=1-6, H2=7-12)
                {
                  case: { $eq: ["$frequency", "S"] },
                  then: {
                    $and: [
                      {
                        $eq: [
                          {
                            $year: {
                              $dateFromString: {
                                dateString: "$createdOn",
                                timezone: "UTC",
                              },
                            },
                          },
                          { $year: { $toDate: startOfTriggeredDate } },
                        ],
                      },
                      {
                        $eq: [
                          {
                            $cond: {
                              if: { $lte: [{ $month: { $dateFromString: { dateString: "$createdOn", timezone: "UTC" } } }, 6] },
                              then: 1,
                              else: 2,
                            },
                          },
                          {
                            $cond: {
                              if: { $lte: [{ $month: { $toDate: startOfTriggeredDate } }, 6] },
                              then: 1,
                              else: 2,
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
                // Yearly frequency match: match same year
                {
                  case: { $eq: ["$frequency", "Y"] },
                  then: {
                    $eq: [
                      {
                        $year: {
                          $dateFromString: {
                            dateString: "$createdOn",
                            timezone: "UTC",
                          },
                        },
                      },
                      { $year: { $toDate: startOfTriggeredDate } },
                    ],
                  },
                },
              ],
              default: false,
            },
          },
        };

        // Use $or to try exact match first, then date-based match
        const filter = {
          $or: [
            // Exact match on attributeId (for newly created/updated values)
            { attributeId: attributeId },
            // Date-based match (for legacy or time-based queries)
            dateBasedFilter,
          ],
        };
        attributeQueries.push(filter);
      }


      const attributeDocs =
        attributeQueries.length > 0
          ? await attributeCollectionName
              .find({ $or: attributeQueries })
              .toArray()
          : [];

      // Build initial attribute value map from exact/date matches
      const attributeValueMap = new Map(
        attributeDocs.map((doc) => [doc.attributeId.toString(), doc.value])
      );
      
      // For any missing attributes, try to find the latest available value (fallback)
      // This handles cases where attribute value doesn't exist for the exact date
      for (const key of inputKeys) {
        const attrId = output[key].attribute;
        if (!attributeValueMap.has(attrId)) {
          // Extract base pattern (typeName#attributeName#frequency) without date
          const attrIdParts = attrId.split('#');
          if (attrIdParts.length >= 3) {
            const basePattern = `${attrIdParts[0]}#${attrIdParts[1]}#${attrIdParts[2]}`;
            // Find the latest document matching the base pattern (any date)
            const latestDoc = await attributeCollectionName
              .findOne(
                {
                  attributeId: { $regex: `^${basePattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}#` }
                },
                {
                  sort: { createdOn: -1 } // Get the most recent one
                }
              );
            
            if (latestDoc) {
              attributeValueMap.set(attrId, latestDoc.value);
              
              // Handle createdOn as Date or string safely
              let createdOnStr = '';
              try {
                if (latestDoc.createdOn instanceof Date) {
                  createdOnStr = latestDoc.createdOn.toISOString();
                } else if (typeof latestDoc.createdOn === 'string') {
                  const parsedDate = new Date(latestDoc.createdOn);
                  if (!isNaN(parsedDate.getTime())) {
                    createdOnStr = parsedDate.toISOString();
                  } else {
                    createdOnStr = String(latestDoc.createdOn);
                  }
                } else {
                  createdOnStr = String(latestDoc.createdOn);
                }
              } catch {
                createdOnStr = String(latestDoc.createdOn);
              }

              console.log(
                `[Calculation ${groupsToReturn[upGrp].calcMapping.calculationId}] Fallback: Using latest value for ${attrId} from date ${createdOnStr}: ${latestDoc.value}`
              );
            }
          }
        }
      }
      
      console.log(`[Calculation ${groupsToReturn[upGrp].calcMapping.calculationId}] Attribute query found ${attributeDocs.length} documents`);
      console.log(`[Calculation ${groupsToReturn[upGrp].calcMapping.calculationId}] Attribute value map:`, 
        Array.from(attributeValueMap.entries()).map(([k, v]) => `${k} = ${v}`).join(', '));
      
      const bulkOps = [];

      const outputKeys = Object.keys(
        groupsToReturn[upGrp].calcMapping.outputJsonSchema
      );
      
      const compiledScripts = {};

      for (const outputKey of outputKeys) {
        // Get jsLogic from mapping (which may have been populated from template)
        const mappingJsLogic = groupsToReturn[upGrp].calcMapping.jsLogic;
        let jsCode = null;
        
        // Try to get code for this specific output key
        if (mappingJsLogic && typeof mappingJsLogic === 'object') {
          jsCode = mappingJsLogic[outputKey];
        } else if (typeof mappingJsLogic === 'string') {
          // If jsLogic is a string (like "B=C" or "A=B"), use it for all outputs
          jsCode = mappingJsLogic;
        }
        
        // If still no code, try to extract from internalJsonSchema pattern
        // For simple cases like "B=C", the logic might be in the template as a string
        if (!jsCode) {
          const outputAttr = groupsToReturn[upGrp].calcMapping.outputJsonSchema[outputKey];
          const inputKeys = Object.keys(groupsToReturn[upGrp].calcMapping.inputJsonSchema);
          // For simple 1-to-1 mappings, construct the logic
          if (inputKeys.length === 1 && outputKeys.length === 1) {
            jsCode = `${outputKey}=${inputKeys[0]};`;
          }
        }
        
        if (!jsCode) {
          throw new Error(`No JavaScript logic found for output ${outputKey} in calculation ${groupsToReturn[upGrp].calcMapping.calculationId}`);
        }
  
        // Safely wrap jsCode to handle complex logic
        // Support multiple patterns:
        // 1. Simple assignment: "B=C" -> execute and return B
        // 2. Complex expression: "A = B + C * 2" -> execute and return A
        // 3. Function with return: "function calc() { return B + C; }" -> execute and return result
        // 4. Multiple statements: "let temp = B + C; A = temp * 2;" -> execute and return A
        
        // Check if code already has a return statement
        const hasReturn = /\breturn\s+/.test(jsCode);
        const hasFunction = /^\s*function\s*/.test(jsCode) || /^\s*\([^)]*\)\s*=>/.test(jsCode);
        
        let wrappedCode;
        if (hasReturn && hasFunction) {
          // Code is a function with return - execute it directly
          wrappedCode = `(function() {
            ${jsCode}
          })();`;
        } else if (hasReturn) {
          // Code has return but not a function - wrap in function
          wrappedCode = `(function() {
            ${jsCode}
          })();`;
        } else {
          // No return - assume it assigns to outputKey and return that variable
          wrappedCode = `(function() {
            ${jsCode}
            return typeof ${outputKey} !== 'undefined' ? ${outputKey} : null;
          })();`;
        }
        
        // Create script with timeout and error handling
        try {
          compiledScripts[outputKey] = new vm.Script(wrappedCode, {
            timeout: 5000, // 5 second timeout
            displayErrors: true
          });
        } catch (compileError) {
          throw new Error(
            `Failed to compile JavaScript for ${outputKey}: ${compileError.message}. Code: ${jsCode.substring(0, 100)}`
          );
        }
      }
   
      const baseContext = {};

      for (const key of inputKeys) {
        const attrId = output[key].attribute;
        const value = attributeValueMap.get(attrId);

        if (value === undefined || value === null) {
          console.warn(`Warning: Missing or null value for attribute ${key} (${attrId}). Available keys in map:`, Array.from(attributeValueMap.keys()));
          // Set to null as default - calculations should handle null values gracefully
          baseContext[key] = null;
        } else {
          // Validate and sanitize input values
          let sanitizedValue = value;
          
          // Convert to number if it's a numeric string
          if (typeof value === 'string' && !isNaN(value) && value.trim() !== '') {
            const numValue = Number(value);
            if (!isNaN(numValue) && isFinite(numValue)) {
              sanitizedValue = numValue;
            }
          }
          
          // Validate number values
          if (typeof sanitizedValue === 'number') {
            if (!isFinite(sanitizedValue)) {
              console.warn(`Warning: Non-finite number for attribute ${key}: ${sanitizedValue}. Setting to null.`);
              sanitizedValue = null;
            }
          }
          
          baseContext[key] = sanitizedValue;
        }
      }
      
      console.log('Base context for calculation:', JSON.stringify(baseContext));
      console.log('Attribute value map keys:', Array.from(attributeValueMap.keys()));
      console.log('Input keys:', inputKeys);
      console.log('Output keys:', outputKeys);

      // Store output attribute info for insert operations
      const outputAttrInfo = [];
      
      // Use triggered date (already extracted at function level)
      
      for (const outputKey of outputKeys) {
        const outputAttr = calcMapping.outputJsonSchema[outputKey];
        const { typeName, attributeName, frequency, offset, attribute } = outputAttr;
        
        // New format: typeName#attributeName#frequency#date (use triggered date, not current date)
        const outputAttrId = typeName && attributeName
          ? `${typeName.name}#${attributeName}#${frequency}#${triggeredDateStr}`
          : `${outputAttr.attribute}_${frequency}`; // Fallback for old format
        const outputOffsetId = offset;
        
        // Store info for potential insert
        outputAttrInfo.push({
          outputKey,
          outputAttrId,
          typeName,
          attributeName: attributeName || outputKey,
          attributeId: attribute || (typeName && attributeName ? attributeName : null),
          frequency,
          outputOffsetId
        });

        const context = {
          ...baseContext,
          result: null,
        };
        
        try {
          // Create isolated context with limited access and safe utilities
          const isolatedContext = vm.createContext({
            ...context,
            // Provide safe Math functions
            Math: Math,
            // Provide safe Number functions
            Number: Number,
            // Provide safe String functions
            String: String,
            // Provide safe Boolean functions
            Boolean: Boolean,
            // Provide safe Date (read-only, no dangerous methods)
            Date: Date,
            // Provide safe Array functions
            Array: Array,
            // Provide safe JSON
            JSON: JSON,
            // Provide mathjs for complex mathematical operations (already imported)
            // This allows users to use functions like math.sqrt(), math.sin(), etc.
            math: {
              // Basic operations
              add: math.add,
              subtract: math.subtract,
              multiply: math.multiply,
              divide: math.divide,
              mod: math.mod,
              pow: math.pow,
              sqrt: math.sqrt,
              cbrt: math.cbrt,
              // Trigonometric
              sin: math.sin,
              cos: math.cos,
              tan: math.tan,
              asin: math.asin,
              acos: math.acos,
              atan: math.atan,
              atan2: math.atan2,
              // Logarithmic
              log: math.log,
              log10: math.log10,
              exp: math.exp,
              // Rounding
              round: math.round,
              floor: math.floor,
              ceil: math.ceil,
              // Comparison
              min: math.min,
              max: math.max,
              abs: math.abs,
              // Constants
              E: math.E,
              PI: math.PI,
              // Utility
              evaluate: math.evaluate,
            },
            // Block dangerous globals
            require: undefined,
            process: undefined,
            global: undefined,
            console: {
              log: () => {}, // Silently ignore console.log
              warn: () => {},
              error: () => {},
            },
            // Block eval and Function constructor
            eval: undefined,
            Function: undefined,
            // Block file system access
            fs: undefined,
            // Block network access
            http: undefined,
            https: undefined,
            // Block child process
            child_process: undefined,
          });
          
          // Execute with timeout protection
          let scriptResult;
          const startTime = Date.now();
          const timeout = 5000; // 5 seconds
          
          try {
            scriptResult = compiledScripts[outputKey].runInContext(isolatedContext, {
              timeout: timeout,
              displayErrors: true
            });
          } catch (execError) {
            if (execError.message && execError.message.includes('Script execution timed out')) {
              throw new Error(
                `JavaScript execution timed out after ${timeout}ms for ${outputKey}. This may indicate an infinite loop or very slow computation.`
              );
            }
            throw execError;
          }
          
          const executionTime = Date.now() - startTime;
          if (executionTime > 1000) {
            console.warn(`Slow JavaScript execution for ${outputKey}: ${executionTime}ms`);
          }
          
          // The script returns the result directly
          let safeResult = scriptResult !== undefined ? scriptResult : isolatedContext[outputKey];

          // Handle special number values
          if (typeof safeResult === 'number') {
            if (!isFinite(safeResult)) {
              // Handle Infinity and NaN
              if (isNaN(safeResult)) {
                throw new Error(`Result for ${outputKey} is NaN (Not a Number). Check your calculation logic.`);
              }
              if (!isFinite(safeResult)) {
                throw new Error(`Result for ${outputKey} is Infinity. This may indicate division by zero or overflow.`);
              }
            }
          }

          // Serialize result safely
          try {
            if (safeResult !== null && typeof safeResult === 'object') {
              // Try to serialize objects/arrays
              const serialized = JSON.parse(JSON.stringify(safeResult));
              // Only allow simple objects/arrays, not complex nested structures
              if (typeof serialized === 'object' && !Array.isArray(serialized) && Object.keys(serialized).length > 10) {
                throw new Error('Result object is too complex. Only simple objects are allowed.');
              }
              safeResult = serialized;
            }
          } catch (e) {
            // If serialization fails, check if it's a primitive
            if (typeof safeResult !== 'number' && typeof safeResult !== 'string' && typeof safeResult !== 'boolean' && safeResult !== null) {
              throw new Error(
                `Result for ${outputKey} is not serializable: ${e.message}. Only primitive values (number, string, boolean, null) or simple objects/arrays are allowed.`
              );
            }
          }

          // Validate result types - allow primitives, null, and simple arrays/objects
          if (safeResult !== null) {
            const resultType = typeof safeResult;
            if (resultType === 'object') {
              // Allow arrays and simple objects
              if (!Array.isArray(safeResult) && safeResult.constructor !== Object) {
                throw new Error(
                  `Invalid result type for ${outputKey}: complex objects are not allowed. Got: ${safeResult.constructor.name}`
                );
              }
              // Limit object/array size
              const size = Array.isArray(safeResult) ? safeResult.length : Object.keys(safeResult).length;
              if (size > 1000) {
                throw new Error(
                  `Result for ${outputKey} is too large (${size} elements). Maximum allowed size is 1000.`
                );
              }
            } else if (resultType !== 'string' && resultType !== 'number' && resultType !== 'boolean') {
              throw new Error(
                `Invalid result type for ${outputKey}: must be a primitive value (string, number, boolean), null, or a simple object/array. Got: ${resultType}`
              );
            }
          }


          results.push({
            attributeId: outputAttrId,
            expression:
              groupsToReturn[upGrp].calcMapping.jsLogic[outputKey],
            result: safeResult,
            outputAttr: outputKey
          });

          // Track changed output attribute for cascading calculations
          // Store in format: typeName#attributeName (without frequency and date) for matching
          if (typeName && attributeName) {
            const baseOutputAttr = `${typeName.name}#${attributeName}`;
            changedOutputAttributes.add(baseOutputAttr);
          }

          const offsetStartTriggeredDate = new Date(startOfTriggeredDate);
          offsetStartTriggeredDate.setUTCDate(
            offsetStartTriggeredDate.getUTCDate() + outputOffsetId
          );

          const offsetStartTriggeredMonth = new Date(startOfTriggeredDate);
          offsetStartTriggeredMonth.setUTCMonth(
            offsetStartTriggeredMonth.getUTCMonth() + outputOffsetId
          );

          const offsetStartTriggeredHours = new Date(startOfTriggeredDate);
          offsetStartTriggeredHours.setUTCHours(
            offsetStartTriggeredHours.getUTCHours() + outputOffsetId
          );
          

          // Use upsert to update if exists, insert if not
          // First try exact match on attributeId (simpler and more reliable)
          const updateFilter = {
            attributeId: outputAttrId
          };
          
          // Prepare document for insert (if document doesn't exist)
          const insertDoc = {
            attributeId: outputAttrId, // Use full identifier as attributeId
            value: safeResult,
            required: "true",
            name: attributeName || outputKey,
            frequency: frequency,
            createdBy: "system",
            createdOn: offsetStartTriggeredDate.toISOString(),
            counter: 0
          };
          
          // Calculate counter for different frequency types
          if (frequency) {
            if (frequency.endsWith('H')) {
              // Hour-based: counter = hour / frequency (e.g., 1H, 2H, 3H)
              const hourFreqNumber = parseInt(frequency.replace('H', '')) || 1;
              insertDoc.counter = Math.floor(offsetStartTriggeredDate.getUTCHours() / hourFreqNumber);
            } else if (frequency === 'D') {
              // Daily: counter = day of year (1-365/366)
              const startOfYear = new Date(Date.UTC(offsetStartTriggeredDate.getUTCFullYear(), 0, 1));
              insertDoc.counter = Math.floor((offsetStartTriggeredDate - startOfYear) / (1000 * 60 * 60 * 24));
            } else if (frequency === 'W') {
              // Weekly: counter = ISO week number (1-53)
              const weekDate = new Date(offsetStartTriggeredDate);
              const d = new Date(Date.UTC(weekDate.getUTCFullYear(), 0, 1));
              const dayNum = weekDate.getUTCDay() || 7;
              d.setUTCDate(d.getUTCDate() + (1 - dayNum));
              const weekNum = Math.ceil((((weekDate - d) / 86400000) + 1) / 7);
              insertDoc.counter = weekNum;
            } else if (frequency === 'M') {
              // Monthly: counter = month (1-12)
              insertDoc.counter = offsetStartTriggeredDate.getUTCMonth() + 1;
            } else if (frequency === 'Q') {
              // Quarterly: counter = quarter (1-4)
              insertDoc.counter = Math.ceil((offsetStartTriggeredDate.getUTCMonth() + 1) / 3);
            } else if (frequency === 'S') {
              // Semi-Annual: counter = half (1 or 2)
              insertDoc.counter = offsetStartTriggeredDate.getUTCMonth() < 6 ? 1 : 2;
            } else if (frequency === 'Y') {
              // Yearly: counter = year
              insertDoc.counter = offsetStartTriggeredDate.getUTCFullYear();
            }
          }

          // Use replaceOne with upsert to ensure full document structure
          bulkOps.push({
            replaceOne: {
              filter: updateFilter,
              replacement: insertDoc,
              upsert: true
            },
          });
        } catch (err) {
          // Provide detailed error information
          const errorMessage = err.message || String(err);
          const errorStack = err.stack ? err.stack.split('\n').slice(0, 3).join('\n') : '';
          
          // Log full error for debugging
          console.error(`JavaScript execution error for ${outputKey}:`, {
            message: errorMessage,
            stack: errorStack,
            calculationId: groupsToReturn[upGrp].calcMapping.calculationId,
            jsCode: groupsToReturn[upGrp].calcMapping.jsLogic?.[outputKey] || groupsToReturn[upGrp].calcMapping.jsLogic,
            context: Object.keys(baseContext).reduce((acc, key) => {
              const val = baseContext[key];
              acc[key] = typeof val === 'number' ? val : typeof val;
              return acc;
            }, {})
          });
          
          // Throw user-friendly error
          throw new Error(
            `Error evaluating JavaScript for ${outputKey}: ${errorMessage}. ` +
            `Check your calculation logic and ensure all input values are valid. ` +
            `Input values: ${Object.keys(baseContext).map(k => `${k}=${baseContext[k]}`).join(', ')}`
          );
        }
      }

      if (bulkOps.length > 0) {
        await attributeCollectionName.bulkWrite(bulkOps);
      }

      // Handle inserts for attributes that don't exist
      // Check each output attribute and insert if not found
      for (const attrInfo of outputAttrInfo) {
        const { outputAttrId, frequency, outputOffsetId, attributeName, attributeId, typeName } = attrInfo;
        const resultForAttr = results.find(r => r.attributeId === outputAttrId);
        if (!resultForAttr) continue;

        const safeResult = resultForAttr.result;
        const offsetStartTriggeredDate = new Date(startOfTriggeredDate);
        offsetStartTriggeredDate.setUTCDate(
          offsetStartTriggeredDate.getUTCDate() + outputOffsetId
        );

        // Build the same complex filter to check if document exists
        const complexFilter = {
          attributeId: outputAttrId,
          $expr: {
            $switch: {
              branches: [
                {
                  case: { $eq: ["$frequency", "D"] },
                  then: {
                    $eq: [
                      {
                        $dateToString: {
                          format: "%Y-%m-%d",
                          date: { $toDate: "$createdOn" },
                          timezone: "UTC",
                        },
                      },
                      {
                        $dateToString: {
                          format: "%Y-%m-%d",
                          date: offsetStartTriggeredDate,
                          timezone: "UTC",
                        },
                      },
                    ],
                  },
                },
                {
                  case: { $eq: ["$frequency", "M"] },
                  then: {
                    $and: [
                      {
                        $eq: [
                          { $month: { $dateFromString: { dateString: "$createdOn", timezone: "UTC" } } },
                          { $month: { $toDate: offsetStartTriggeredDate } }
                        ]
                      },
                      {
                        $eq: [
                          { $year: { $dateFromString: { dateString: "$createdOn", timezone: "UTC" } } },
                          { $year: { $toDate: offsetStartTriggeredDate } }
                        ]
                      }
                    ]
                  }
                },
                {
                  case: { $regexMatch: { input: "$frequency", regex: /^\d*H$/ } },
                  then: {
                    $and: [
                      {
                        $eq: [
                          {
                            $dateToString: {
                              format: "%Y-%m-%d",
                              date: { $toDate: "$createdOn" },
                              timezone: "UTC",
                            },
                          },
                          {
                            $dateToString: {
                              format: "%Y-%m-%d",
                              date: offsetStartTriggeredDate,
                              timezone: "UTC",
                            },
                          },
                        ],
                      },
                      {
                        $eq: [
                          "$counter",
                          {
                            $let: {
                              vars: {
                                hourFreqNumber: {
                                  $convert: {
                                    input: { $replaceAll: { input: "$frequency", find: "H", replacement: "" } },
                                    to: "int",
                                    onError: 1,
                                    onNull: 1,
                                  },
                                },
                                hour: { $hour: { $toDate: "$createdOn" } },
                              },
                              in: { $floor: { $divide: ["$$hour", "$$hourFreqNumber"] } },
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
                // Weekly frequency match: match same week (year + ISO week number)
                {
                  case: { $eq: ["$frequency", "W"] },
                  then: {
                    $and: [
                      {
                        $eq: [
                          {
                            $year: {
                              $dateFromString: {
                                dateString: "$createdOn",
                                timezone: "UTC",
                              },
                            },
                          },
                          { $year: { $toDate: offsetStartTriggeredDate } },
                        ],
                      },
                      {
                        $eq: [
                          {
                            $week: {
                              $dateFromString: {
                                dateString: "$createdOn",
                                timezone: "UTC",
                              },
                            },
                          },
                          { $week: { $toDate: offsetStartTriggeredDate } },
                        ],
                      },
                    ],
                  },
                },
                // Quarterly frequency match: match same quarter
                {
                  case: { $eq: ["$frequency", "Q"] },
                  then: {
                    $and: [
                      {
                        $eq: [
                          {
                            $year: {
                              $dateFromString: {
                                dateString: "$createdOn",
                                timezone: "UTC",
                              },
                            },
                          },
                          { $year: { $toDate: offsetStartTriggeredDate } },
                        ],
                      },
                      {
                        $eq: [
                          {
                            $ceil: {
                              $divide: [
                                {
                                  $month: {
                                    $dateFromString: {
                                      dateString: "$createdOn",
                                      timezone: "UTC",
                                    },
                                  },
                                },
                                3,
                              ],
                            },
                          },
                          {
                            $ceil: {
                              $divide: [
                                { $month: { $toDate: offsetStartTriggeredDate } },
                                3,
                              ],
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
                // Semi-Annual frequency match: match same half-year
                {
                  case: { $eq: ["$frequency", "S"] },
                  then: {
                    $and: [
                      {
                        $eq: [
                          {
                            $year: {
                              $dateFromString: {
                                dateString: "$createdOn",
                                timezone: "UTC",
                              },
                            },
                          },
                          { $year: { $toDate: offsetStartTriggeredDate } },
                        ],
                      },
                      {
                        $eq: [
                          {
                            $cond: {
                              if: { $lte: [{ $month: { $dateFromString: { dateString: "$createdOn", timezone: "UTC" } } }, 6] },
                              then: 1,
                              else: 2,
                            },
                          },
                          {
                            $cond: {
                              if: { $lte: [{ $month: { $toDate: offsetStartTriggeredDate } }, 6] },
                              then: 1,
                              else: 2,
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
                // Yearly frequency match: match same year
                {
                  case: { $eq: ["$frequency", "Y"] },
                  then: {
                    $eq: [
                      {
                        $year: {
                          $dateFromString: {
                            dateString: "$createdOn",
                            timezone: "UTC",
                          },
                        },
                      },
                      { $year: { $toDate: offsetStartTriggeredDate } },
                    ],
                  },
                },
              ],
              default: false,
            },
          },
        };

        // Note: replaceOne with upsert (in bulkOps above) handles both update and insert
        // No need for separate insert logic here
      }
    }

    return results;
  } catch (err) {
    console.error("Error in newPerformOperations:", err);
    return {
      token: "500",
      response: "Calculation failed",
      error: err.message,
    };
  }
}

export default {
  getCalculation,
  segregateOperations,
  detectCyclesInGraph,
  topologicalSort,
  performOperationsOptimized,
  storeTopologicalOrder,
  getStoredTopologicalOrder,
  invalidateTopologicalOrders,
  generateGraphId,
  generateGraphHash,
  newPerformOperations,
};