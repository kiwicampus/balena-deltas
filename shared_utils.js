const { getSdk } = require('balena-sdk');
const balena = getSdk({ apiUrl: "https://api.balena-cloud.com/" });

// Utility function for retrying async operations
const retryOperation = async (operation, maxRetries = 3, delay = 1000) => {
    // Get the operation name by looking for "await functionName(" or "await obj.func.name("
    const operationName = operation.toString()
        .match(/await\s+([\w\.]+)\(/)?.[1]
        || 'Unknown Operation';

    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
        try {
            return await operation();
        } catch (error) {
            if (attempt === maxRetries + 1) throw error;
            let delay_ms = delay * attempt;
            console.log(`Operation "${operationName}" - Attempt ${attempt} failed, retrying in ${delay_ms}ms...`);
            await new Promise(resolve => setTimeout(resolve, delay_ms));
        }
    }
};

// Function to get the fleet ID from the fleet name
async function getFleetIdByName(fleetName) {
    try {
        const fleet = await retryOperation(
            async () => await balena.models.application.getAppByName(fleetName)
        );
        return fleet.id;
    } catch (error) {
        console.error(`[${fleetName}] Failed to get fleet ID for fleet name "${fleetName}": ${error.message}`);
        return null;
    }
}

// Function to get the correct revision readable by the user
function getRevision(release) {
    let revision = release.revision;
    let semver = release.semver;
    // if semver is 0.0.0 then final rev should be semver+revision, otherwise just semver because revision is set to 0 if manually modified
    let finalRev = semver === '0.0.0' ? `${semver}+rev${revision}` : semver;
    return finalRev;
}

module.exports = {
    balena,
    retryOperation,
    getFleetIdByName,
    getRevision
}; 