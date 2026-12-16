//! How much a score depends on the weights it was given.
//!
//! A method's weights are a calibration, not a law: nudging one by a tenth
//! moves the surface, and a surveyor deciding where to spend a day deserves to
//! see how far. This perturbs the weights deterministically — no randomness, so
//! the same run answers the same number — and reports the spread per pixel.
//!
//! The family is fixed and small: for each criterion in turn one set with that
//! weight ×1.1 and one with it ×0.9, the others left as calibrated, plus one set
//! with every weight ×1.05 and one with every weight ×0.95. That is 2n+2 sets —
//! fourteen for a six-criterion method — few enough to compute inside a run and
//! enough to show which end of the calibration the answer hangs on. A tenth is
//! the size of nudge a calibration can plausibly absorb; a twentieth moves every
//! weight at once, which is what a run that distrusts the whole set of weights
//! would look like.
//!
//! Each set is divided by *its own* sum, never by the calibrated total. A mean
//! must stay a mean: scaling one weight up by a tenth and re-dividing by the
//! original total would leave a surface that is 1.01 times too bright, and the
//! band would report that arithmetic as uncertainty. Normalising by the set is
//! also what makes the honest corner cases come out right — a single criterion
//! scaled is the same calibration and has no band, and a calibration that piles
//! all its weight on one criterion has nothing left to reallocate.
//!
//! What this is not: a confidence interval, a probability, an error bar. It is a
//! local sensitivity — how far the weighted mean moves under a tenth's nudge —
//! and it is widest where the weight sits on criteria that pull against the
//! score they produce. It says how much of an answer rests on the calibration;
//! it says nothing about whether the calibration was right.

/// One perturbation of a calibration: the weights it hands to the weighted mean,
/// and the sum to divide by — its own, never the calibrated total.
pub(crate) struct WeightSet {
    pub(crate) weights: Vec<f64>,
    pub(crate) total: f64,
}

/// How many sets [`weight_sets`] builds for `criteria` criteria: two per
/// criterion, plus the two that move every weight at once.
pub(crate) fn weight_set_count(criteria: usize) -> usize {
    2 * criteria + 2
}

/// The perturbation family, in a fixed order: for each criterion, its ×1.1 set
/// and then its ×0.9 set; then every weight ×1.05 and ×0.95.
///
/// The order is fixed rather than incidental. The spread is summed in floating
/// point, so a stable order is what lets two runs of the same workspace agree to
/// the last digit instead of merely to the same decimal place.
pub(crate) fn weight_sets(weights: &[f64]) -> Vec<WeightSet> {
    let mut sets = Vec::with_capacity(weight_set_count(weights.len()));
    for (index, weight) in weights.iter().enumerate() {
        for factor in [1.1, 0.9] {
            let mut perturbed = weights.to_vec();
            perturbed[index] = weight * factor;
            sets.push(weight_set(perturbed));
        }
    }
    for factor in [1.05, 0.95] {
        sets.push(weight_set(
            weights.iter().map(|weight| weight * factor).collect(),
        ));
    }
    debug_assert_eq!(sets.len(), weight_set_count(weights.len()));
    sets
}

/// A set's own sum: the normaliser the weighted mean dividing by it uses.
fn weight_set(weights: Vec<f64>) -> WeightSet {
    let total = weights.iter().sum();
    WeightSet { weights, total }
}

/// The population standard deviation of the weighted mean across [`weight_sets`].
///
/// `values` is one pixel array per criterion, `weights` the calibrated weights
/// in the same order, `total` their sum (the normaliser the run divided by). The
/// result has the length of the pixel arrays: NaN where the criteria do not all
/// have evidence, because a spread over missing evidence is not a spread.
///
/// `total` is checked, not used: each set divides by its own sum (see the module
/// notes), so the band is unchanged by scaling the calibration as a whole. The
/// value the caller passes is the run's own normaliser, and it is only required
/// to be positive and finite — a surface that was never normalised has nothing
/// worth perturbing. A `total` that disagrees with `weights` is a caller bug
/// this function cannot detect, which is why the numbers here are all that the
/// band claims.
///
/// Precondition, checked rather than assumed: one weight per criterion, at least
/// one weight, and pixel arrays of equal length. Anything else returns an empty
/// vector — the caller refuses the run first, and a spread over a grid this
/// function had to guess would be a number about nothing. A calibration whose
/// perturbed sums never normalise (only reachable with negative weights, which
/// the runs do not allow) returns NaN per pixel instead: still a statement,
/// where an empty vector would read as "no pixels".
pub fn spread(values: &[Vec<f64>], weights: &[f64], total: f64) -> Vec<f64> {
    if values.is_empty() || weights.is_empty() || values.len() != weights.len() {
        return Vec::new();
    }
    let pixels = values[0].len();
    if values.iter().any(|band| band.len() != pixels) {
        return Vec::new();
    }
    if !total.is_finite() || total <= 0.0 {
        return Vec::new();
    }
    let sets = weight_sets(weights);
    if sets
        .iter()
        .any(|set| !set.total.is_finite() || set.total <= 0.0)
    {
        return vec![f64::NAN; pixels];
    }

    let mut spread = Vec::with_capacity(pixels);
    for pixel in 0..pixels {
        // Welford's running mean and squared deviation, not sum(x²)−n·mean².
        // A flat pixel scores within an ulp of the same value under every set;
        // subtracting two nearly-equal squares would leave ~1e-17 of rounding
        // (≈0.16·ε for a mid-range score), and the square root turns that into
        // 7e-9 — a floor the band would carry on every method that has one. The
        // running form has no such cancellation, so a flat pixel reads as zero.
        let mut count = 0.0_f64;
        let mut mean = 0.0_f64;
        let mut squared_deviation = 0.0_f64;
        let mut evidenced = true;
        for set in &sets {
            let mut score = 0.0;
            for (band, weight) in values.iter().zip(&set.weights) {
                let value = band[pixel];
                if !value.is_finite() {
                    evidenced = false;
                    break;
                }
                score += value * weight;
            }
            if !evidenced {
                break;
            }
            let set_mean = score / set.total;
            count += 1.0;
            let delta = set_mean - mean;
            mean += delta / count;
            squared_deviation += delta * (set_mean - mean);
        }
        if !evidenced {
            spread.push(f64::NAN);
            continue;
        }
        // Population variance (divide by n, not n−1): the sets are the whole
        // family, fixed in advance, not a sample drawn from one. The clamp only
        // absorbs a rounding sign.
        spread.push((squared_deviation / count).max(0.0).sqrt());
    }
    spread
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The pixel arrays a run hands over: one band per criterion.
    fn bands(columns: &[&[f64]]) -> Vec<Vec<f64>> {
        columns.iter().map(|band| band.to_vec()).collect()
    }

    #[test]
    fn a_single_criterion_cannot_move_under_its_own_perturbation() {
        // One criterion, however its weight is nudged, divides back to itself:
        // the perturbation is a calibration the run already had.
        let values = bands(&[&[0.2, 0.9, 0.0, 1.0]]);
        let band = spread(&values, &[1.0], 1.0);
        assert_eq!(band.len(), 4);
        // A bound, not an equality: x·1.1/1.1 is not bit-identical to x, and
        // that dust is all that is left of the band.
        assert!(band.iter().all(|value| *value < 1e-12), "{band:?}");
    }

    #[test]
    fn a_calibration_that_rests_on_one_criterion_has_no_band() {
        // The least even calibration there is, and the smallest band: with every
        // point of weight on the first criterion, its nudge divides out and the
        // other weights have nothing to reallocate. Lopsided is not the same as
        // uncertain, which is why the band is a sensitivity and not a score.
        let values = bands(&[&[0.0], &[1.0], &[0.5]]);
        let band = spread(&values, &[1.0, 0.0, 0.0], 1.0);
        assert_eq!(band.len(), 1);
        assert!(band[0] < 1e-12, "{band:?}");
    }

    #[test]
    fn two_equal_criteria_on_equal_weights_do_not_move() {
        // Equal evidence on equal pull cancels in every set: the weighted mean is
        // the shared value whatever the weights are, so there is nothing to move.
        let values = bands(&[&[0.5, 0.25], &[0.5, 0.25]]);
        let band = spread(&values, &[0.5, 0.5], 1.0);
        assert_eq!(band.len(), 2);
        assert!(band.iter().all(|value| *value < 1e-12), "{band:?}");
    }

    #[test]
    fn a_flat_pixel_has_no_spread() {
        // Three criteria that agree at 0.4 score 0.4 under every set: a flat
        // patch of ground is not made uncertain by the calibration.
        let values = bands(&[&[0.4, 0.0], &[0.4, 0.0], &[0.4, 0.0]]);
        let band = spread(&values, &[0.2, 0.3, 0.5], 1.0);
        assert_eq!(band.len(), 2);
        assert!(band.iter().all(|value| *value < 1e-12), "{band:?}");
    }

    #[test]
    fn a_pixel_missing_a_criterion_is_nan() {
        // NoData is contagion, not zero: a band computed over evidence that is
        // missing would be a claim about ground nobody measured.
        let values = bands(&[&[0.5, f64::NAN, 0.5], &[0.5, 0.5, 0.1]]);
        let band = spread(&values, &[0.75, 0.25], 1.0);
        assert_eq!(band.len(), 3);
        assert!(band[1].is_nan());
        assert!(band[0].is_finite() && band[2].is_finite(), "{band:?}");
    }

    #[test]
    fn an_uneven_calibration_holds_a_wider_band_than_an_even_one() {
        // Three criteria agree at 1.0 and one says 0.0. Split evenly, each nudge
        // moves an average of near-equal contributions; put half the weight on
        // the dissenting criterion and every nudge has more to move. (Measured:
        // 0.0097 even against 0.0131 uneven.) The band peaks somewhere between
        // the two extremes — at one weight carrying everything it is back to
        // zero — so this compares two calibrations, it does not order them.
        let values = bands(&[&[0.0], &[1.0], &[1.0], &[1.0]]);
        let even = spread(&values, &[0.25, 0.25, 0.25, 0.25], 1.0)[0];
        let uneven = spread(&values, &[0.5, 0.1, 0.2, 0.2], 1.0)[0];
        assert!(even > 0.0, "{even}");
        assert!((even - 0.009692).abs() < 1e-5, "{even}");
        assert!((uneven - 0.013075).abs() < 1e-5, "{uneven}");
        assert!(uneven > even * 1.2, "{even} -> {uneven}");
    }

    #[test]
    fn a_scaled_calibration_gives_the_same_band() {
        // Each set divides by its own sum, so 0.6/0.4 and 3/2 are one
        // calibration. Had the sets divided by the total passed in, this run
        // would have reported five times the band for the same weights.
        let values = bands(&[&[0.2, 0.9], &[0.5, 0.1]]);
        let calibrated = spread(&values, &[0.6, 0.4], 1.0);
        let rescaled = spread(&values, &[3.0, 2.0], 5.0);
        assert_eq!(calibrated.len(), 2);
        for (left, right) in calibrated.iter().zip(&rescaled) {
            assert!((left - right).abs() < 1e-12, "{left} != {right}");
        }
    }

    #[test]
    fn six_criteria_build_fourteen_weight_sets() {
        // The arithmetic the band's own note quotes: two per criterion, plus the
        // two that move every weight at once.
        let weights = [0.1, 0.1, 0.1, 0.1, 0.1, 0.5];
        let sets = weight_sets(&weights);
        assert_eq!(weight_set_count(6), 14);
        assert_eq!(sets.len(), weight_set_count(weights.len()));
        assert_eq!(sets.len(), 14);
        // Criterion four (index 3) owns sets 6 and 7, and only its own weight
        // moved in them.
        assert!((sets[6].weights[3] - 0.11).abs() < 1e-12);
        assert!((sets[7].weights[3] - 0.09).abs() < 1e-12);
        for index in [0, 1, 2, 4, 5] {
            assert_eq!(sets[6].weights[index], weights[index]);
            assert_eq!(sets[7].weights[index], weights[index]);
        }
        // Every set carries its own sum, and the last two scale the whole
        // calibration: 0.1 x 5 + 0.5 sums to 1.
        for set in &sets {
            let own: f64 = set.weights.iter().sum();
            assert!((set.total - own).abs() < 1e-12);
        }
        assert!((sets[12].total - 1.05).abs() < 1e-12);
        assert!((sets[13].total - 0.95).abs() < 1e-12);
    }

    #[test]
    fn mismatched_lengths_are_refused_rather_than_guessed() {
        // The caller refuses these runs before they get here; the point is that
        // this function never turns a disagreement into a number.
        let ragged = bands(&[&[0.5, 0.5, 0.5], &[0.5, 0.5]]);
        assert!(spread(&ragged, &[0.5, 0.5], 1.0).is_empty());
        let values = bands(&[&[0.5], &[0.5]]);
        assert!(spread(&values, &[], 1.0).is_empty());
        assert!(spread(&values, &[1.0], 1.0).is_empty());
        assert!(spread(&[], &[], 1.0).is_empty());
        assert!(spread(&values, &[0.5, 0.5], 0.0).is_empty());
        assert!(spread(&values, &[0.5, 0.5], f64::NAN).is_empty());
        // Negative weights are the one way a perturbed set fails to normalise;
        // that is NaN per pixel, not a silent zero.
        let cancel = spread(&values, &[1.0, -0.9], 0.1);
        assert_eq!(cancel.len(), 1);
        assert!(cancel[0].is_nan());
    }
}
