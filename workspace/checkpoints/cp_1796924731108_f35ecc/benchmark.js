// Runnable Node.js script for Build Center & Execution Console
function computePrimes(limit) {
  const primes = [];
  for (let n = 2; n <= limit; n++) {
    let isPrime = true;
    for (let d = 2; d * d <= n; d++) {
      if (n % d === 0) {
        isPrime = false;
        break;
      }
    }
    if (isPrime) primes.push(n);
  }
  return primes;
}

const primes = computePrimes(100);
console.log('AI Manager Node.js Sandbox Check');
console.log('Primes up to 100:', primes.length, 'values');
console.log('First 10:', primes.slice(0, 10).join(', '));
