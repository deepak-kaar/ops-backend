const FREQUENCY_MAP = {
    'H'        : { pattern: '0 * * * *'      },  // top of every hour
    'D'         : { pattern: '0 0 * * *'      },  // midnight every day
    'W'        : { pattern: '0 0 * * 0'      },  // midnight every Sunday
    'M'       : { pattern: '0 0 1 * *'      },  // midnight on 1st of month
    'Q'   : { pattern: '0 0 1 1,4,7,10 *' },// Jan, Apr, Jul, Oct 1st
    'S' : { pattern: '0 0 1 1,7 *'    },  // Jan 1st and Jul 1st
    'Y'        : { pattern: '0 0 1 1 *'      },  // Jan 1st every year
};

const FREQUENCY_LABELS = {
    'H'        : 'Runs at the start of every hour',
    'D'         : 'Runs every day at midnight',
    'W'        : 'Runs every Sunday at midnight',
    'M'       : 'Runs on the 1st of every month at midnight',
    'Q'   : 'Runs on Jan 1, Apr 1, Jul 1, Oct 1 at midnight',
    'S' : 'Runs on Jan 1 and Jul 1 at midnight',
    'Y'        : 'Runs on January 1st every year at midnight',
};

function parseFrequency(frequencyString) {
    const trimmed = frequencyString?.trim();
    if (!FREQUENCY_MAP[trimmed]) {
        throw new Error(
            `Unknown frequency: "${trimmed}". Valid values: ${Object.keys(FREQUENCY_MAP).join(', ')}`
        );
    }
    return FREQUENCY_MAP[trimmed];
}

function getNextRunDescription(frequencyString) {
    return FREQUENCY_LABELS[frequencyString?.trim()] 
        ?? `Unknown frequency: ${frequencyString}`;
}

export { parseFrequency, FREQUENCY_MAP, getNextRunDescription };
