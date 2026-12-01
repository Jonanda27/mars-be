const cron = require('node-cron');
const prisma = require('../config/db');
const { getWitDateParts } = require('../utils/domainHelpers');

// Run everyday at Midnight WIT: '0 0 * * *'
const initPenaltyCron = () => {
  cron.schedule('0 0 * * *', async () => {
    console.log('[Cron] Running daily penalty check for Overdue invoices...');
    try {
      const todayWit = getWitDateParts(new Date());

      // Find all invoices that are Unpaid, Overdue, or Partially Paid and past their due_date
      const invoices = await prisma.invoices.findMany({
        where: {
          status: {
            in: ['Unpaid', 'Overdue', 'Partially Paid']
          },
          due_date: {
            lt: todayWit.startOfDayUtc
          }
        },
        include: {
          contracts: true
        }
      });

      let updatedCount = 0;

      for (const invoice of invoices) {
        if (!invoice.due_date) continue;

        // Hitung selisih hari keterlambatan (WIT)
        const dueWit = getWitDateParts(invoice.due_date);
        const diffDays = Math.floor((todayWit.startOfDayUtc.getTime() - dueWit.startOfDayUtc.getTime()) / (1000 * 60 * 60 * 24));

        if (diffDays >= 14) {
          // Rumus selaras dengan contractMonitor (Perbup 25/2024): 1% per bulan dari sisa pokok, maks 24 bulan
          const bulanTelat = Math.min(Math.ceil(diffDays / 30), 24);
          const remainingPrincipal = Math.max(0, Number(invoice.amount) - Number(invoice.paid_amount || 0));

          if (bulanTelat > 0 && remainingPrincipal > 0) {
            const penaltyAmount = remainingPrincipal * 0.01 * bulanTelat;

            await prisma.invoices.update({
              where: { id: invoice.id },
              data: {
                status: invoice.status === 'Partially Paid' ? 'Partially Paid' : 'Overdue',
                penalty_amount: penaltyAmount
              }
            });
            
            updatedCount++;
          }
        }
      }

      console.log(`[Cron] Penalty check completed. Updated ${updatedCount} invoices to Overdue with penalties.`);
    } catch (error) {
      console.error('[Cron Error] Failed to execute penalty check:', error);
    }
  });
  console.log('[Cron] Penalty & Overdue logic initialized (Runs daily at midnight).');
};

module.exports = { initPenaltyCron };
