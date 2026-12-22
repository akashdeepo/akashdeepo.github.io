/* BibTeX for each paper, one entry per .paper in DOM order (the bibtex buttons use data-i = DOM index).
   The stat and note shown on the page live only in index.html. */

const DOSSIERS = [
    {
        // P1 — Amortized inference where the bootstrap fails
        bibtex: `@article{deep2026amortized,
  title={Amortized Inference for Sampling Distributions Where the Bootstrap Fails},
  author={Deep, Akash},
  journal={arXiv preprint arXiv:2607.16666},
  year={2026}
}`
    },
    {
        // P2 — Local Gaussian correlation in the tails
        bibtex: `@article{deep2026local,
  title={Local Gaussian Correlation in the Tails: A Scarcity Diagnostic, an Optimal Local Bandwidth, and the Limits of Adaptivity},
  author={Deep, Akash and Deep, Gagan},
  journal={arXiv preprint arXiv:2607.03888},
  year={2026}
}`
    },
    {
        // P3 — Probability weighting meets heavy tails
        bibtex: `@article{deep2025probability,
  title={Probability Weighting Meets Heavy Tails: An Econometric Framework for Behavioral Asset Pricing},
  author={Deep, Akash and Rachev, Svetlozar T. and Fabozzi, Frank J.},
  journal={arXiv preprint arXiv:2511.16563},
  year={2025}
}`
    },
    {
        // P4 — Probability-weighting functions for NTS laws (under review)
        bibtex: `@unpublished{deep2026pwfnts,
  title={Probability-Weighting Functions for Normal Tempered-Stable Laws: Orthogonal Channels and Information-Theoretic Indices},
  author={Deep, Akash and Divelgama, Bhathiya and Trindade, A. Alexandre and Lindquist, W. Brent and Rachev, Svetlozar T. and Fabozzi, Frank J.},
  note={Working paper, under review},
  year={2026}
}`
    },
    {
        // P5 — Does volatility persistence forecast volatility? (JRFM)
        bibtex: `@article{deep2026persistence,
  title={Does Volatility Persistence Forecast Volatility? Rolling Long Memory, Crisis Windows, and Implied Volatility},
  author={Deep, Akash and Appiah, Nicholas and Rachev, Svetlozar T.},
  journal={Journal of Risk and Financial Management},
  volume={19},
  number={12},
  pages={993},
  year={2026},
  publisher={MDPI},
  doi={10.3390/jrfm19120993}
}`
    },
    {
        // P6 — Interpretable hypothesis-driven trading (QFE, accepted)
        bibtex: `@article{deep2026interpretable,
  title={Interpretable Hypothesis-Driven Trading: A Walk-Forward Validation Framework for Microstructure-Inspired Daily Proxies},
  author={Deep, Gagan and Deep, Akash and Lamptey, William},
  journal={Quantitative Finance and Economics},
  volume={10},
  number={4},
  year={2026},
  note={Accepted, forthcoming. Preprint: arXiv:2512.12924}
}`
    },
    {
        // P7 — Random forests in high-frequency trading (JRFM)
        bibtex: `@article{deep2025riskadjusted,
  title={Risk-Adjusted Performance of Random Forest Models in High-Frequency Trading},
  author={Deep, Akash and Shirvani, Abootaleb and Monico, Chris and Rachev, Svetlozar and Fabozzi, Frank J.},
  journal={Journal of Risk and Financial Management},
  volume={18},
  number={3},
  pages={142},
  year={2025},
  publisher={MDPI}
}`
    },
    {
        // P8 — Google Trends–augmented XGBoost (JBEF)
        bibtex: `@article{deep2026googletrends,
  title={Google Trends--Augmented XGBoost for market volatility prediction: A machine learning early warning system},
  author={Deep, Gagan and Deep, Akash and Rachev, Svetlozar T. and Fabozzi, Frank J.},
  journal={Journal of Behavioral and Experimental Finance},
  volume={49},
  pages={101159},
  year={2026},
  publisher={Elsevier}
}`
    },
    {
        // P9 — The critical transaction cost in market impact games
        bibtex: `@article{deep2026critical,
  title={The Critical Transaction Cost in Market Impact Games: A Proof for Convex Decay Kernels, and Counterexamples},
  author={Deep, Akash and Rachev, Svetlozar T.},
  journal={arXiv preprint arXiv:2612.01403},
  year={2026}
}`
    },
    {
        // P10 — The memory of money (working paper)
        bibtex: `@unpublished{deep2026memorymoney,
  title={The Memory of Money: Track-Record Windows and Whether Crowding Cycles},
  author={Deep, Akash},
  note={Working paper. Replication package: doi:10.5281/zenodo.22077602},
  year={2026}
}`
    },
    {
        // P11 — Binary tree option pricing with microstructure
        bibtex: `@article{deep2025binarytree,
  title={Binary Tree Option Pricing Under Market Microstructure Effects: A Random Forest Approach},
  author={Deep, Akash and Monico, Chris and Lindquist, W. Brent and Rachev, Svetlozar T. and Fabozzi, Frank J.},
  journal={arXiv preprint arXiv:2507.16701},
  year={2025}
}`
    },
    {
        // P12 — Monte Carlo + ensemble forecasting (QFE)
        bibtex: `@article{deep2024advanced,
  title={Advanced financial market forecasting: integrating Monte Carlo simulations with ensemble Machine Learning models},
  author={Deep, Akash},
  journal={Quantitative Finance and Economics},
  volume={8},
  number={2},
  pages={286--314},
  year={2024},
  doi={10.3934/QFE.2024011}
}`
    },
];
