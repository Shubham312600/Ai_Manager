# Runnable Python 3 script for AI Manager Execution Engine
import math
import platform

values = [12.4, 15.8, 14.1, 19.3, 16.5, 13.9]
mean = sum(values) / len(values)
variance = sum((x - mean) ** 2 for x in values) / len(values)
stddev = math.sqrt(variance)

print(f"Python Runtime: {platform.python_version()}")
print(f"Samples: {len(values)} | Mean: {mean:.2f} | StdDev: {stddev:.2f}")
